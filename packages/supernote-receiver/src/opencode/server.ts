import { join } from "node:path";
import {
  EventStore,
  WebhookVerificationError,
  errorMessage,
  processDelivery,
  type Delivery,
} from "../core/index.ts";
import type { ReceiverConfig } from "./config";
import { createDeliveryHandlers } from "./delivery";
import { OpenCodeClient } from "./opencode-client";

const WEBHOOK_PATH = "/webhook";
const HEALTH_PATH = "/healthz";
const HEALTH_BODY = { status: "ok" };

const MAX_BODY_BYTES = 1024 * 1024;
const DELIVERY_TIMEOUT_MS = 30_000;

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const HTTP_PAYLOAD_TOO_LARGE = 413;
const HTTP_SERVICE_UNAVAILABLE = 503;

const STATE_DATABASE_FILENAME = "webhook-events.sqlite";

export interface ReceiverOptions {
  log?: (message: string) => void;
}

export interface RunningReceiver {
  url: string;
  stop: () => Promise<void>;
}

interface ReceiverDependencies {
  config: ReceiverConfig;
  store: EventStore;
  openCode: OpenCodeClient;
  log: (message: string) => void;
}

function defaultLog(message: string): void {
  console.log(message);
}

function lowercaseHeaders(
  headers: Headers,
): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = {};
  headers.forEach((value, name) => {
    result[name.toLowerCase()] = value;
  });
  return result;
}

// Read at most one body limit into memory; a larger body is rejected before
// verification so an unauthenticated sender cannot exhaust memory.
async function readLimitedBody(request: Request): Promise<Uint8Array | null> {
  const stream = request.body;
  if (!stream) {
    return new Uint8Array();
  }

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (!value) {
      continue;
    }

    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      // The client may already have gone away; a failed cancel must not turn
      // the size rejection into a 500.
      try {
        await reader.cancel();
      } catch {
        // Nothing left to read.
      }
      return null;
    }
    chunks.push(value);
  }

  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

async function handleWebhook(
  deps: ReceiverDependencies,
  request: Request,
): Promise<Response> {
  const body = await readLimitedBody(request);
  if (body === null) {
    return new Response(null, { status: HTTP_PAYLOAD_TOO_LARGE });
  }

  // One deadline covers verification, both bridge fetches, and both OpenCode
  // calls, so a stalled dependency cannot hold a delivery open past 30 s.
  const signal = AbortSignal.timeout(DELIVERY_TIMEOUT_MS);
  const delivery: Delivery = {
    body,
    headers: lowercaseHeaders(request.headers),
    secret: deps.config.webhookSecret,
    store: deps.store,
    log: deps.log,
    ...createDeliveryHandlers(
      {
        bridgeApiURL: deps.config.bridgeApiURL,
        agentToken: deps.config.agentToken,
        sessionDirectory: deps.config.sessionDirectory,
        model: deps.config.model,
        store: deps.store,
        openCode: deps.openCode,
        log: deps.log,
      },
      signal,
    ),
  };

  try {
    await processDelivery(delivery);
    return new Response(null, { status: HTTP_OK });
  } catch (error) {
    // A bad or malformed delivery is not retryable; the bridge retries 5xx,
    // so an invalid signature must not produce a 503.
    if (error instanceof WebhookVerificationError) {
      deps.log(`Rejected Supernote webhook: ${errorMessage(error)}`);
      return new Response(null, { status: HTTP_OK });
    }

    deps.log(`Supernote delivery failed: ${errorMessage(error)}`);
    return new Response(null, { status: HTTP_SERVICE_UNAVAILABLE });
  }
}

function handleHTTP(
  deps: ReceiverDependencies,
  request: Request,
): Promise<Response> | Response {
  const pathname = new URL(request.url).pathname;
  if (request.method === "POST" && pathname === WEBHOOK_PATH) {
    return handleWebhook(deps, request);
  }
  if (request.method === "GET" && pathname === HEALTH_PATH) {
    return Response.json(HEALTH_BODY);
  }
  return new Response(null, { status: HTTP_NOT_FOUND });
}

/**
 * Start the receiver. Bun binds the socket immediately; the returned URL
 * reflects the real port, which matters when the configured port is zero.
 */
export async function startReceiver(
  config: ReceiverConfig,
  options: ReceiverOptions = {},
): Promise<RunningReceiver> {
  const log = options.log ?? defaultLog;
  const store = new EventStore(
    join(config.stateDirectory, STATE_DATABASE_FILENAME),
  );
  const openCode = new OpenCodeClient(
    config.openCodeURL,
    config.openCodePassword,
  );
  const deps: ReceiverDependencies = { config, store, openCode, log };

  let server: ReturnType<typeof Bun.serve>;
  try {
    server = Bun.serve({
      hostname: config.listenHost,
      port: config.port,
      maxRequestBodySize: MAX_BODY_BYTES,
      fetch: (request) => handleHTTP(deps, request),
    });
  } catch (error) {
    // A bind failure must not leave the SQLite handle open.
    store.close();
    throw error;
  }

  let stopped = false;
  return {
    url: server.url.toString(),
    stop: async () => {
      if (stopped) {
        return;
      }
      stopped = true;
      await server.stop(true);
      store.close();
    },
  };
}
