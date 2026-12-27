// Zero-dependency Streamable HTTP adapter for the transport-agnostic Waybook
// MCP core (`src/mcpCore.ts`). Designed for local loopback use or self-hosted
// exposure behind Tailscale Funnel / Cloudflare Tunnel with Bearer auth.

import { createHash, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import {
  MCP_DEFAULT_PROTOCOL_VERSION,
  RPC_PARSE_ERROR,
  handleMcpJsonRpcPayload,
  rpcError,
  type McpApi,
} from "../src/mcpCore.ts";

const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_PORT = 4182;
const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const ALLOWED_ORIGIN_PROTOCOLS = new Set(["http:", "https:"]);
const CONTENT_TYPE_JSON = "application/json; charset=utf-8";
const CORS_ALLOW_METHODS = "GET, POST, DELETE, OPTIONS";
const CORS_ALLOW_HEADERS =
  "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id";
const CORS_EXPOSE_HEADERS = "Mcp-Session-Id, WWW-Authenticate";
const WWW_AUTHENTICATE_VALUE = 'Bearer realm="waybook-mcp", error="invalid_token"';
const BEARER_HEADER_PATTERN = /^Bearer\s+(.+)$/i;

const HTTP_OK = 200;
const HTTP_ACCEPTED = 202;
const HTTP_NO_CONTENT = 204;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_METHOD_NOT_ALLOWED = 405;
const HTTP_PAYLOAD_TOO_LARGE = 413;

export interface McpHttpServerOptions {
  api: McpApi;
  host?: string;
  port?: number;
  token?: string;
  baseUrl?: string;
  allowUnauthenticatedLoopback?: boolean;
  maxBodyBytes?: number;
  closeSyncOnShutdown?: boolean;
}

export interface McpHttpServerHandle {
  server: Server;
  url: string;
  port: number;
  host: string;
  close: () => Promise<void>;
}

class PayloadTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Request body exceeds limit of ${maxBytes} bytes`);
    this.name = "PayloadTooLargeError";
  }
}

function normalizeHostname(rawHost: string): string {
  const trimmed = rawHost.trim().toLowerCase();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function isLoopbackHostname(rawHost: string): boolean {
  return LOOPBACK_HOSTS.has(normalizeHostname(rawHost));
}

function formatHostForUrl(host: string): string {
  const normalized = normalizeHostname(host);
  return normalized.includes(":") ? `[${normalized}]` : normalized;
}

function normalizeBaseUrl(rawBaseUrl: string | undefined): string | undefined {
  if (rawBaseUrl === undefined) {
    return undefined;
  }
  const trimmed = rawBaseUrl.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  const parsed = new URL(trimmed);
  if (!ALLOWED_ORIGIN_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(`Invalid baseUrl protocol "${parsed.protocol}"; expected http: or https:`);
  }
  return trimmed.replace(/\/+$/, "");
}

function hashToken(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function verifyBearerToken(
  authorizationHeader: string | undefined,
  expectedDigest: Buffer,
): boolean {
  if (authorizationHeader === undefined) {
    return false;
  }
  const match = BEARER_HEADER_PATTERN.exec(authorizationHeader.trim());
  if (!match) {
    return false;
  }
  const candidate = match[1].trim();
  if (candidate.length === 0) {
    return false;
  }
  return timingSafeEqual(expectedDigest, hashToken(candidate));
}

function parseHttpOrigin(originHeader: string): URL | null {
  if (originHeader === "null") {
    return null;
  }
  try {
    const parsed = new URL(originHeader);
    return ALLOWED_ORIGIN_PROTOCOLS.has(parsed.protocol) ? parsed : null;
  } catch {
    return null;
  }
}

function isAllowedLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (hostHeader === undefined || hostHeader.trim().length === 0) {
    return false;
  }
  try {
    const parsed = new URL(`http://${hostHeader.trim()}`);
    return isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

function isAllowedLoopbackOrigin(originHeader: string): boolean {
  const parsed = parseHttpOrigin(originHeader);
  if (parsed === null) {
    return false;
  }
  return isLoopbackHostname(parsed.hostname);
}

function applyCorsHeaders(req: IncomingMessage, res: ServerResponse, authRequired: boolean): void {
  const originHeader = req.headers.origin;
  if (typeof originHeader === "string" && originHeader.length > 0) {
    const parsed = parseHttpOrigin(originHeader);
    if (parsed !== null && (authRequired || isLoopbackHostname(parsed.hostname))) {
      res.setHeader("Access-Control-Allow-Origin", originHeader);
      res.setHeader("Vary", "Origin");
    }
  } else if (authRequired) {
    res.setHeader("Access-Control-Allow-Origin", "*");
  }
  res.setHeader("Access-Control-Allow-Methods", CORS_ALLOW_METHODS);
  res.setHeader("Access-Control-Allow-Headers", CORS_ALLOW_HEADERS);
  res.setHeader("Access-Control-Expose-Headers", CORS_EXPOSE_HEADERS);
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  extraHeaders?: Record<string, string>,
): void {
  res.statusCode = status;
  res.setHeader("Content-Type", CONTENT_TYPE_JSON);
  if (extraHeaders !== undefined) {
    for (const [name, value] of Object.entries(extraHeaders)) {
      res.setHeader(name, value);
    }
  }
  res.end(JSON.stringify(payload));
}

function sendUnauthorized(res: ServerResponse): void {
  sendJson(
    res,
    HTTP_UNAUTHORIZED,
    { ok: false, error: "Unauthorized: valid Bearer token required" },
    { "WWW-Authenticate": WWW_AUTHENTICATE_VALUE, "Cache-Control": "no-store" },
  );
}

function sendForbidden(res: ServerResponse, message: string): void {
  sendJson(res, HTTP_FORBIDDEN, { ok: false, error: message }, { "Cache-Control": "no-store" });
}

function sendMethodNotAllowed(res: ServerResponse, allow: string): void {
  sendJson(
    res,
    HTTP_METHOD_NOT_ALLOWED,
    { ok: false, error: "Method Not Allowed" },
    { Allow: allow },
  );
}

async function readBodyText(req: IncomingMessage, maxBodyBytes: number): Promise<string> {
  const contentLengthHeader = req.headers["content-length"];
  if (typeof contentLengthHeader === "string" && /^\d+$/.test(contentLengthHeader.trim())) {
    const declaredLength = Number(contentLengthHeader.trim());
    if (declaredLength > maxBodyBytes) {
      throw new PayloadTooLargeError(maxBodyBytes);
    }
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer);
    totalBytes += buffer.length;
    if (totalBytes > maxBodyBytes) {
      throw new PayloadTooLargeError(maxBodyBytes);
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function isMcpPath(pathname: string): boolean {
  return pathname === "/mcp" || pathname === "/mcp/";
}

function isProtectedResourceMetadataPath(pathname: string): boolean {
  return (
    pathname === "/.well-known/oauth-protected-resource" ||
    pathname === "/.well-known/oauth-protected-resource/mcp"
  );
}

function validateLoopbackRequest(req: IncomingMessage): string | null {
  if (!isAllowedLoopbackHostHeader(req.headers.host)) {
    return "Forbidden: non-loopback Host header rejected without bearer auth";
  }
  const originHeader = req.headers.origin;
  if (typeof originHeader === "string" && !isAllowedLoopbackOrigin(originHeader)) {
    return "Forbidden: cross-origin request rejected on unauthenticated loopback server";
  }
  return null;
}

export async function startMcpHttpServer(
  options: McpHttpServerOptions,
): Promise<McpHttpServerHandle> {
  const host = (options.host ?? DEFAULT_HOST).trim();
  if (host.length === 0) {
    throw new Error("HTTP host must not be empty");
  }
  const port = options.port ?? DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid HTTP port "${String(options.port)}"; expected integer 0..65535`);
  }
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  if (!Number.isInteger(maxBodyBytes) || maxBodyBytes <= 0) {
    throw new Error("maxBodyBytes must be a positive integer");
  }

  const normalizedToken = options.token?.trim() ?? "";
  const authRequired = normalizedToken.length > 0;
  const expectedTokenDigest = authRequired ? hashToken(normalizedToken) : null;
  const loopbackHost = isLoopbackHostname(host);
  const allowUnauthenticatedLoopback = options.allowUnauthenticatedLoopback ?? loopbackHost;

  if (!authRequired && (!loopbackHost || !allowUnauthenticatedLoopback)) {
    throw new Error(
      `Refusing to start unauthenticated waybook-mcp HTTP server on "${host}". Set --token or WAYBOOK_HTTP_TOKEN.`,
    );
  }

  const explicitBaseUrl = normalizeBaseUrl(options.baseUrl);
  let effectiveBaseUrl = explicitBaseUrl ?? `http://${formatHostForUrl(host)}:${port}`;
  let requestChain: Promise<void> = Promise.resolve();

  const runSerialized = <T>(work: () => Promise<T>): Promise<T> => {
    const next = requestChain.then(work, work);
    requestChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = (req.method ?? "GET").toUpperCase();
    const requestUrl = new URL(req.url ?? "/", "http://localhost");
    const pathname = requestUrl.pathname;

    if (pathname === "/health") {
      if (method !== "GET") {
        sendMethodNotAllowed(res, "GET");
        return;
      }
      sendJson(
        res,
        HTTP_OK,
        {
          ok: true,
          mode: "waybook-mcp-http",
          transport: "streamable-http",
          protocol: MCP_DEFAULT_PROTOCOL_VERSION,
          authRequired,
        },
        { "Cache-Control": "no-store" },
      );
      return;
    }

    if (isProtectedResourceMetadataPath(pathname)) {
      if (method !== "GET") {
        sendMethodNotAllowed(res, "GET");
        return;
      }
      sendJson(
        res,
        HTTP_OK,
        {
          resource: `${effectiveBaseUrl}/mcp`,
          bearer_methods_supported: ["header"],
        },
        { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" },
      );
      return;
    }

    if (isMcpPath(pathname)) {
      if (!authRequired && (method === "OPTIONS" || method === "DELETE" || method === "POST")) {
        const loopbackError = validateLoopbackRequest(req);
        if (loopbackError !== null) {
          sendForbidden(res, loopbackError);
          return;
        }
      }

      if (method === "OPTIONS") {
        applyCorsHeaders(req, res, authRequired);
        res.statusCode = HTTP_NO_CONTENT;
        res.end();
        return;
      }

      applyCorsHeaders(req, res, authRequired);

      if (method === "GET") {
        sendMethodNotAllowed(res, "POST, DELETE, OPTIONS");
        return;
      }

      if (method === "DELETE") {
        if (
          authRequired &&
          expectedTokenDigest !== null &&
          !verifyBearerToken(req.headers.authorization, expectedTokenDigest)
        ) {
          sendUnauthorized(res);
          return;
        }
        res.statusCode = HTTP_NO_CONTENT;
        res.end();
        return;
      }

      if (method !== "POST") {
        sendMethodNotAllowed(res, "POST, DELETE, OPTIONS");
        return;
      }

      if (
        authRequired &&
        expectedTokenDigest !== null &&
        !verifyBearerToken(req.headers.authorization, expectedTokenDigest)
      ) {
        sendUnauthorized(res);
        return;
      }

      let rawBody: string;
      try {
        rawBody = await readBodyText(req, maxBodyBytes);
      } catch (error) {
        if (error instanceof PayloadTooLargeError) {
          res.setHeader("Connection", "close");
          sendJson(
            res,
            HTTP_PAYLOAD_TOO_LARGE,
            { ok: false, error: error.message },
            { "Cache-Control": "no-store" },
          );
          req.resume();
          return;
        }
        throw error;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        sendJson(res, HTTP_BAD_REQUEST, rpcError(null, RPC_PARSE_ERROR, "Could not parse JSON"), {
          "Cache-Control": "no-store",
        });
        return;
      }

      const result = await runSerialized(() =>
        handleMcpJsonRpcPayload(parsed, options.api, { disableLocalFilePath: true }),
      );
      if (result === null) {
        res.statusCode = HTTP_ACCEPTED;
        res.setHeader("Cache-Control", "no-store");
        res.end();
        return;
      }

      sendJson(res, HTTP_OK, result, {
        "Cache-Control": "no-store",
        "MCP-Protocol-Version": MCP_DEFAULT_PROTOCOL_VERSION,
      });
      return;
    }

    sendJson(res, HTTP_NOT_FOUND, { ok: false, error: "Not found" });
  };

  const server = createServer((req, res) => {
    handleRequest(req, res).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: message });
      } else {
        res.end();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });

  const address = server.address();
  if (address === null || typeof address !== "object") {
    server.close();
    throw new Error("Could not determine HTTP server listening address");
  }
  const actualPort = address.port;
  const serverUrl = `http://${formatHostForUrl(host)}:${actualPort}`;
  effectiveBaseUrl = explicitBaseUrl ?? serverUrl;

  let closePromise: Promise<void> | null = null;
  const close = (): Promise<void> => {
    if (closePromise !== null) {
      return closePromise;
    }
    closePromise = (async () => {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
      await requestChain;
      if (options.closeSyncOnShutdown !== false) {
        const closeableSync = options.api.sync as
          | { close?: () => void | Promise<void> }
          | undefined;
        if (typeof closeableSync?.close === "function") {
          await closeableSync.close();
        }
      }
    })();
    return closePromise;
  };

  return { server, url: serverUrl, port: actualPort, host, close };
}
