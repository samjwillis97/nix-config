// Thin Node stdio JSON-RPC 2.0 adapter for the transport-agnostic Waybook
// MCP core (`src/mcpCore.ts`). Supports newline-delimited messages over
// stdin/stdout plus CLI sync utilities.

import { randomUUID } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

import { formatAgentActorLabel, sanitizeIdentityField } from "../src/identity.ts";
import {
  RPC_INTERNAL_ERROR,
  RPC_PARSE_ERROR,
  handleMcpRequest,
  isPlainRecord,
  readRequestId,
  registerMcpIdentityState,
  rpcError,
  type JsonRpcResponse,
  type McpApi,
  type McpIdentityState,
} from "../src/mcpCore.ts";
import { WAYBOOK_TOOLS } from "../src/toolRegistry.ts";
import { FileStore } from "./fileStore.ts";
import { createSyncHost } from "./syncHost.ts";

export { handleMcpRequest, type McpApi } from "../src/mcpCore.ts";

const OWNER_ENV = "WAYBOOK_OWNER";
const AGENT_NAME_ENV = "WAYBOOK_AGENT_NAME";
const IDENTITY_FILE = "identity.json";
const PRIVATE_DIR_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const DEFAULT_FALLBACK_AGENT_NAME = "mcp-agent";

export interface CreateMcpApiOptions {
  ownerName?: string;
  agentName?: string;
}

interface PersistedMcpIdentity {
  ownerName?: string;
  agentName?: string;
}

function readPersistedIdentity(dataDir: string): PersistedMcpIdentity {
  try {
    const raw = readFileSync(path.join(dataDir, IDENTITY_FILE), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) {
      return {};
    }
    const ownerName =
      typeof parsed.ownerName === "string" ? sanitizeIdentityField(parsed.ownerName) : "";
    const agentName =
      typeof parsed.agentName === "string" ? sanitizeIdentityField(parsed.agentName) : "";
    return {
      ...(ownerName !== "" ? { ownerName } : {}),
      ...(agentName !== "" ? { agentName } : {}),
    };
  } catch {
    return {};
  }
}

function writePersistedIdentity(dataDir: string, identity: PersistedMcpIdentity): void {
  mkdirSync(dataDir, { recursive: true, mode: PRIVATE_DIR_MODE });
  const targetPath = path.join(dataDir, IDENTITY_FILE);
  const tempPath = path.join(dataDir, `.${IDENTITY_FILE}.${process.pid}.${randomUUID()}.tmp`);
  const payload: PersistedMcpIdentity = {};
  if (identity.ownerName !== undefined && identity.ownerName !== "") {
    payload.ownerName = identity.ownerName;
  }
  if (identity.agentName !== undefined && identity.agentName !== "") {
    payload.agentName = identity.agentName;
  }
  writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: PRIVATE_FILE_MODE,
  });
  chmodSync(tempPath, PRIVATE_FILE_MODE);
  renameSync(tempPath, targetPath);
}

export function createMcpApi(dataDir?: string, options: CreateMcpApiOptions = {}): McpApi {
  const store = new FileStore(dataDir);
  const sync = createSyncHost(store);
  const persisted = readPersistedIdentity(store.dataDir);
  const envOwner = sanitizeIdentityField(process.env[OWNER_ENV] ?? "");
  const envAgentName = sanitizeIdentityField(process.env[AGENT_NAME_ENV] ?? "");
  const explicitOwner =
    options.ownerName !== undefined ? sanitizeIdentityField(options.ownerName) : envOwner;
  const explicitAgentName =
    options.agentName !== undefined ? sanitizeIdentityField(options.agentName) : envAgentName;

  const ownerName = explicitOwner || persisted.ownerName || undefined;
  const defaultAgentName = explicitAgentName || persisted.agentName || undefined;
  const state: McpIdentityState = explicitAgentName !== "" ? { explicitAgentName } : {};

  const api: McpApi = {
    store,
    dataDir: store.dataDir,
    sync,
    ...(ownerName === undefined ? {} : { ownerName }),
    ...(defaultAgentName === undefined ? {} : { defaultAgentName }),
  };

  api.setIdentity = (input) => {
    const currentPersisted = readPersistedIdentity(store.dataDir);
    let nextOwner = api.ownerName;
    let nextPersistedOwner = currentPersisted.ownerName;
    if (input.ownerName !== undefined) {
      const sanitizedOwner = sanitizeIdentityField(input.ownerName);
      nextOwner = sanitizedOwner !== "" ? sanitizedOwner : undefined;
      nextPersistedOwner = nextOwner;
      api.ownerName = nextOwner;
    }

    let nextPersistedAgent = currentPersisted.agentName;
    if (input.agentName !== undefined) {
      const sanitizedAgent = sanitizeIdentityField(input.agentName);
      if (sanitizedAgent !== "") {
        state.explicitAgentName = sanitizedAgent;
        api.defaultAgentName = sanitizedAgent;
        nextPersistedAgent = sanitizedAgent;
      } else {
        delete state.explicitAgentName;
        nextPersistedAgent = undefined;
        api.defaultAgentName =
          state.clientName !== undefined
            ? formatAgentActorLabel(state.clientName, api.ownerName)
            : undefined;
      }
    } else if (
      input.ownerName !== undefined &&
      state.explicitAgentName === undefined &&
      state.clientName !== undefined
    ) {
      api.defaultAgentName = formatAgentActorLabel(state.clientName, api.ownerName);
    }

    writePersistedIdentity(store.dataDir, {
      ...(nextPersistedOwner === undefined ? {} : { ownerName: nextPersistedOwner }),
      ...(nextPersistedAgent === undefined ? {} : { agentName: nextPersistedAgent }),
    });

    const baseAgent = api.defaultAgentName ?? state.clientName ?? DEFAULT_FALLBACK_AGENT_NAME;
    const actorLabel = formatAgentActorLabel(baseAgent, api.ownerName);
    return {
      ...(api.ownerName === undefined ? {} : { ownerName: api.ownerName }),
      ...(api.defaultAgentName === undefined ? {} : { agentName: api.defaultAgentName }),
      actorLabel,
    };
  };

  registerMcpIdentityState(api, state);
  return api;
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
        const requestId = isPlainRecord(message) ? readRequestId(message) : null;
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

function parseIdentityFlags(argv: readonly string[]): {
  ownerName?: string;
  agentName?: string;
  rest: string[];
} {
  let ownerName: string | undefined;
  let agentName: string | undefined;
  const rest: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--owner") {
      const value = argv[index + 1];
      if (!value || value.trim() === "") {
        throw new Error("Missing name after --owner");
      }
      ownerName = value;
      index += 1;
      continue;
    }
    if (token.startsWith("--owner=")) {
      const value = token.slice("--owner=".length);
      if (value.trim() === "") {
        throw new Error("Missing name after --owner=");
      }
      ownerName = value;
      continue;
    }
    if (token === "--agent-name") {
      const value = argv[index + 1];
      if (!value || value.trim() === "") {
        throw new Error("Missing name after --agent-name");
      }
      agentName = value;
      index += 1;
      continue;
    }
    if (token.startsWith("--agent-name=")) {
      const value = token.slice("--agent-name=".length);
      if (value.trim() === "") {
        throw new Error("Missing name after --agent-name=");
      }
      agentName = value;
      continue;
    }
    rest.push(token);
  }

  return {
    ...(ownerName === undefined ? {} : { ownerName }),
    ...(agentName === undefined ? {} : { agentName }),
    rest,
  };
}

async function runCliCommand(argv: readonly string[]): Promise<boolean> {
  const command = argv[0];
  if (command === undefined) {
    return false;
  }

  if (command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(
      `Usage: waybook-mcp [options] [command]\n\n` +
        `Options:\n` +
        `  --owner <name>            Owner name for attribution (or WAYBOOK_OWNER)\n` +
        `  --agent-name <name>       Agent name override (or WAYBOOK_AGENT_NAME)\n\n` +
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
  const { ownerName, agentName, rest } = parseIdentityFlags(process.argv.slice(2));
  const run =
    rest.length > 0
      ? runCliCommand(rest).then(() => undefined)
      : runMcpStdio(
          createMcpApi(undefined, {
            ...(ownerName === undefined ? {} : { ownerName }),
            ...(agentName === undefined ? {} : { agentName }),
          }),
        );
  run.catch((error: unknown) => {
    console.error("Waybook MCP server failed", error);
    process.exitCode = 1;
  });
}

// Re-export tool metadata for tests and callers that inspect available tools.
export { WAYBOOK_TOOLS as MCP_TOOLS };
