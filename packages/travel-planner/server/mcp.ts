// Thin Node stdio JSON-RPC 2.0 adapter for the transport-agnostic Waybook
// tool registry. Supports newline-delimited messages over stdin/stdout.

import { realpathSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import { WAYBOOK_TOOLS, executeWaybookTool } from "../src/toolRegistry.ts";
import type {
  WaybookSyncApi,
  WaybookToolDefinition,
  WaybookToolMutation,
} from "../src/toolRegistry.ts";
import type { Store } from "../src/store.ts";
import type { PhotonFetch } from "../src/photon.ts";
import { FileStore } from "./fileStore.ts";
import { createSyncHost } from "./syncHost.ts";

const SERVER_NAME = "waybook-mcp";
const SERVER_VERSION = "1.0.0";
const DEFAULT_PROTOCOL_VERSION = "2025-06-18";
const JSON_RPC_VERSION = "2.0";
const RPC_PARSE_ERROR = -32700;
const RPC_INVALID_REQUEST = -32600;
const RPC_METHOD_NOT_FOUND = -32601;
const RPC_INTERNAL_ERROR = -32603;
const TOOL_DESCRIPTION =
  "Trip planning tools backed by local Waybook JSON trip files. " +
  "Read a trip before editing, then pass its current revision in a batch; " +
  "stale revisions are rejected so concurrent edits are never overwritten.";
const STALE_REVISION_HINT = " Re-read the trip with waybook_get_trip to get the latest revision.";

interface JsonRpcResponse {
  jsonrpc: typeof JSON_RPC_VERSION;
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
  };
}

interface ToolTextContent {
  type: "text";
  text: string;
}

interface ToolCallResult {
  content: ToolTextContent[];
  isError?: boolean;
}

export interface McpApi {
  store: Store;
  dataDir?: string;
  defaultAgentName?: string;
  fetchImpl?: PhotonFetch;
  sync?: WaybookSyncApi;
  onMutation?: (event: WaybookToolMutation) => void;
}

export function createMcpApi(dataDir?: string): McpApi {
  const store = new FileStore(dataDir);
  const sync = createSyncHost(store);
  return { store, dataDir: store.dataDir, sync };
}

function toMcpToolDescriptor(tool: WaybookToolDefinition) {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: {
      readOnlyHint: Boolean(tool.readOnlyHint),
      destructiveHint: Boolean(tool.destructiveHint ?? tool.consequentialHint),
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function okResult(value: unknown): ToolCallResult {
  return {
    content: [{ type: "text", text: JSON.stringify(value) }],
  };
}

function errorResult(message: string): ToolCallResult {
  const lower = message.toLowerCase();
  const hint = lower.includes("stale revision") ? STALE_REVISION_HINT : "";
  return {
    content: [{ type: "text", text: `${message}${hint}` }],
    isError: true,
  };
}

function rpcError(id: string | number | null, code: number, message: string): JsonRpcResponse {
  return {
    jsonrpc: JSON_RPC_VERSION,
    id,
    error: { code, message },
  };
}

function rpcResult(id: string | number | null, result: unknown): JsonRpcResponse {
  return {
    jsonrpc: JSON_RPC_VERSION,
    id,
    result,
  };
}

function readRequestId(record: Record<string, unknown>): string | number | null {
  const id = record.id;
  if (typeof id === "string" || typeof id === "number") {
    return id;
  }
  return null;
}

function handleToolCall(params: unknown, api: McpApi): Promise<ToolCallResult> | ToolCallResult {
  if (!isRecord(params)) {
    return {
      content: [{ type: "text", text: "Tool call params must be an object" }],
      isError: true,
    };
  }
  const name = params.name;
  if (typeof name !== "string" || name.length === 0) {
    return {
      content: [{ type: "text", text: "Tool call is missing a tool name" }],
      isError: true,
    };
  }
  const args = params.arguments === undefined ? {} : params.arguments;
  return Promise.resolve()
    .then(() => executeWaybookTool(api, name, args))
    .then((value) => okResult(value))
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      return errorResult(message);
    });
}

export async function handleMcpRequest(msg: unknown, api: McpApi): Promise<JsonRpcResponse | null> {
  if (!isRecord(msg)) {
    return rpcError(null, RPC_INVALID_REQUEST, "Request must be a JSON object");
  }
  const hasId = Object.hasOwn(msg, "id");
  const id = readRequestId(msg);
  if (msg.jsonrpc !== JSON_RPC_VERSION) {
    return rpcError(
      id,
      RPC_INVALID_REQUEST,
      `Unsupported JSON-RPC version: ${String(msg.jsonrpc)}`,
    );
  }
  if (typeof msg.method !== "string" || msg.method.length === 0) {
    return rpcError(id, RPC_INVALID_REQUEST, "Request method must be a string");
  }
  const method = msg.method;
  const params = msg.params ?? {};

  if (method === "notifications/initialized") {
    return null;
  }
  if (!hasId) {
    return null;
  }

  if (method === "initialize") {
    const requestedVersion =
      isRecord(params) && typeof params.protocolVersion === "string"
        ? params.protocolVersion
        : DEFAULT_PROTOCOL_VERSION;
    if (
      isRecord(params) &&
      isRecord(params.clientInfo) &&
      typeof params.clientInfo.name === "string"
    ) {
      const clientName = params.clientInfo.name.trim();
      if (clientName !== "") {
        api.defaultAgentName = clientName;
      }
    }
    return rpcResult(id, {
      protocolVersion: requestedVersion,
      capabilities: { tools: {} },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      instructions: TOOL_DESCRIPTION,
    });
  }
  if (method === "ping") {
    return rpcResult(id, {});
  }
  if (method === "tools/list") {
    return rpcResult(id, { tools: WAYBOOK_TOOLS.map(toMcpToolDescriptor) });
  }
  if (method === "tools/call") {
    try {
      const result = await handleToolCall(params, api);
      return rpcResult(id, result);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return rpcResult(id, {
        content: [{ type: "text", text: message }],
        isError: true,
      });
    }
  }

  return rpcError(id, RPC_METHOD_NOT_FOUND, `Method not found: ${method}`);
}

function writeResponse(response: JsonRpcResponse): void {
  process.stdout.write(`${JSON.stringify(response)}\n`);
}

// Runs the newline-delimited JSON-RPC loop on stdin/stdout. Diagnostics go to
// stderr so stdout remains a clean MCP transport.
export async function runMcpStdio(api: McpApi = createMcpApi()): Promise<void> {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });
  let chain: Promise<void> = Promise.resolve();

  rl.on("line", (line: string) => {
    chain = chain.then(async () => {
      const trimmed = line.trim();
      if (trimmed.length === 0) {
        return;
      }
      let message: unknown;
      try {
        message = JSON.parse(trimmed);
      } catch {
        writeResponse(rpcError(null, RPC_PARSE_ERROR, "Could not parse JSON line"));
        return;
      }
      try {
        const response = await handleMcpRequest(message, api);
        if (response !== null) {
          writeResponse(response);
        }
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        const requestId = isRecord(message) ? readRequestId(message) : null;
        writeResponse(rpcError(requestId, RPC_INTERNAL_ERROR, errorMessage));
      }
    });
  });

  await new Promise<void>((resolve) => {
    rl.on("close", () => resolve());
  });
  await chain;
}

function isMainModule(metaUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return path.resolve(entry) === fileURLToPath(metaUrl);
  }
}

async function runCliCommand(argv: readonly string[]): Promise<boolean> {
  const command = argv[0];
  if (command === undefined) {
    return false;
  }

  if (command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(
      `Usage: waybook-mcp [command]\n\n` +
        `Commands:\n` +
        `  (no args)                 Start MCP JSON-RPC server over stdio\n` +
        `  pair "<shareLink>" [--relay <url>]\n` +
        `                            Join a shared trip and persist sync credentials\n` +
        `  status [tripId]           Print sync status for one or all trips\n` +
        `  sync [tripId]             Sync one or all trips now\n` +
        `  revoke <tripId>           Stop sharing a trip for everyone\n` +
        `  help, -h, --help          Show this help message\n`,
    );
    return true;
  }

  const store = new FileStore();
  const host = createSyncHost(store);
  try {
    if (command === "pair") {
      const shareLink = argv[1];
      if (shareLink === undefined || shareLink.trim().length === 0) {
        throw new Error('Usage: waybook-mcp pair "<shareLink>" [--relay <url>]');
      }
      const relayFlagIndex = argv.indexOf("--relay");
      const relayUrl = relayFlagIndex >= 0 ? argv[relayFlagIndex + 1] : undefined;
      if (relayFlagIndex >= 0 && (!relayUrl || relayUrl.trim() === "")) {
        throw new Error("Missing URL after --relay");
      }
      const summary = await host.joinTrip({
        shareLink,
        ...(relayUrl === undefined ? {} : { relayUrl }),
      });
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      return true;
    }

    if (command === "status") {
      const tripId = argv[1];
      const trips = host.getStatus(tripId);
      process.stdout.write(`${JSON.stringify({ count: trips.length, trips }, null, 2)}\n`);
      return true;
    }

    if (command === "sync") {
      const tripId = argv[1];
      const trips = await host.syncNow(tripId);
      process.stdout.write(`${JSON.stringify({ count: trips.length, trips }, null, 2)}\n`);
      return true;
    }

    if (command === "revoke") {
      const tripId = argv[1];
      if (tripId === undefined || tripId.trim().length === 0) {
        throw new Error("Usage: waybook-mcp revoke <tripId>");
      }
      await host.stopSharingForEveryone(tripId);
      process.stdout.write(`${JSON.stringify({ tripId, revoked: true }, null, 2)}\n`);
      return true;
    }

    throw new Error(
      `Unknown command "${command}". Expected: pair, status, sync, revoke, or no arguments for MCP stdio.`,
    );
  } finally {
    host.close();
  }
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  const run = args.length > 0 ? runCliCommand(args).then(() => undefined) : runMcpStdio();
  run.catch((error: unknown) => {
    console.error("Waybook MCP server failed", error);
    process.exitCode = 1;
  });
}

// Re-export tool metadata for tests and callers that inspect available tools.
export { WAYBOOK_TOOLS as MCP_TOOLS };
