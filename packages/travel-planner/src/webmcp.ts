// Feature-detected WebMCP adapter for Waybook's transport-agnostic tool
// registry. The W3C WebML CG draft has moved its host object between
// document.modelContext, window.toolManager and the legacy
// navigator.modelContext, so each surface is probed in order without ever
// touching browser globals unsafely.

import type { Store } from "./store.ts";
import {
  WAYBOOK_TOOLS,
  executeWaybookTool,
  type WaybookSyncApi,
  type WaybookToolDefinition,
  type WaybookToolMutation,
} from "./toolRegistry.ts";
import { IndexedDbVaultBackend, type VaultBackend } from "./vault.ts";

const defaultVaultBackend = new IndexedDbVaultBackend();

const SYNC_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
  "waybook_enable_sync",
  "waybook_join_trip",
  "waybook_sync_status",
  "waybook_sync_now",
  "waybook_disable_sync",
]);

const DOCUMENT_MODEL_CONTEXT_SURFACE = "document.modelContext";
const WINDOW_TOOL_MANAGER_SURFACE = "window.toolManager";
const NAVIGATOR_MODEL_CONTEXT_SURFACE = "navigator.modelContext";
const NO_SURFACE = "none";

const MODEL_CONTEXT_PROPERTY = "modelContext";
const TOOL_MANAGER_PROPERTY = "toolManager";
const REGISTER_TOOL_PROPERTY = "registerTool";

const PROMISE_THEN_PROPERTY = "then";
const DISPOSER_METHOD_NAMES = ["abort", "dispose", "unregister"] as const;

const TEXT_CONTENT_TYPE = "text";
const EMPTY_JSON_TEXT = "null";
const STALE_REVISION_HINT =
  " Re-read the trip with waybook_query_summary (or waybook_get_trip) to get the latest revision.";

export type WebMcpSurface =
  | typeof DOCUMENT_MODEL_CONTEXT_SURFACE
  | typeof WINDOW_TOOL_MANAGER_SURFACE
  | typeof NAVIGATOR_MODEL_CONTEXT_SURFACE
  | typeof NO_SURFACE;

interface WebMcpStatus {
  supported: boolean;
  surface: WebMcpSurface;
  registeredCount: number;
}

export interface WebMcpHandle {
  status: WebMcpStatus;
  unregister: () => void;
}

interface WebMcpTarget {
  document?: unknown;
  window?: unknown;
  navigator?: unknown;
}

export interface RegisterWebMcpOptions {
  store: Store;
  vault?: VaultBackend;
  sync?: WaybookSyncApi;
  defaultAgentName?: string;
  getOwnerName?: () => string | undefined;
  onMutation?: (event: WaybookToolMutation) => void;
  target?: {
    document?: unknown;
    window?: unknown;
    navigator?: unknown;
  };
}

interface WebMcpHost {
  registerTool: Function;
  unregisterTool?: Function;
}

interface WebMcpToolAnnotations {
  readOnlyHint?: boolean;
  consequentialHint?: boolean;
  destructiveHint?: boolean;
  openWorldHint?: boolean;
}

interface WebMcpToolRegistration {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  execute: (args: unknown) => Promise<WebMcpToolResult>;
  annotations?: WebMcpToolAnnotations;
}

interface WebMcpToolResult {
  content: Array<{ type: typeof TEXT_CONTENT_TYPE; text: string }>;
  isError?: boolean;
}

interface RegistrationRecord {
  name: string;
  result: unknown;
}

type RegistrationOutcome = { ok: true; result: unknown } | { ok: false };

// Probes document.modelContext, window.toolManager and legacy
// navigator.modelContext in draft priority order. Missing globals and throwing
// property accessors resolve to the unsupported surface.
export function detectWebMcpSurface(target?: {
  document?: unknown;
  window?: unknown;
  navigator?: unknown;
}): {
  surface: WebMcpSurface;
  host: { registerTool: Function; unregisterTool?: Function } | null;
} {
  const { documentEnv, windowEnv, navigatorEnv } = resolveTarget(target);

  const documentModelContext = readProperty(documentEnv, MODEL_CONTEXT_PROPERTY);
  const documentHost = asWebMcpHost(documentModelContext);
  if (documentHost !== null) {
    return { surface: DOCUMENT_MODEL_CONTEXT_SURFACE, host: documentHost };
  }

  const toolManager = readProperty(windowEnv, TOOL_MANAGER_PROPERTY);
  const toolManagerHost = asWebMcpHost(toolManager);
  if (toolManagerHost !== null) {
    return { surface: WINDOW_TOOL_MANAGER_SURFACE, host: toolManagerHost };
  }

  const navigatorModelContext = readProperty(navigatorEnv, MODEL_CONTEXT_PROPERTY);
  const navigatorHost = asWebMcpHost(navigatorModelContext);
  if (navigatorHost !== null) {
    return {
      surface: NAVIGATOR_MODEL_CONTEXT_SURFACE,
      host: navigatorHost,
    };
  }

  return { surface: NO_SURFACE, host: null };
}

// Registers every Waybook tool against the detected WebMCP host. Registering
// one tool never prevents the remaining tools from being attempted.
export function registerWaybookWebMcp(options: RegisterWebMcpOptions): WebMcpHandle {
  const detection = detectWebMcpSurface(options.target);
  if (detection.host === null) {
    return createUnsupportedHandle();
  }

  const host = detection.host;
  const toolsToRegister =
    options.sync === undefined
      ? WAYBOOK_TOOLS.filter((tool) => !SYNC_TOOL_NAMES.has(tool.name))
      : WAYBOOK_TOOLS;
  const registered: RegistrationRecord[] = [];
  for (const tool of toolsToRegister) {
    const registration = buildToolRegistration(options, tool);
    const outcome = registerWithAnnotationsFallback(host, registration);
    if (!outcome.ok) {
      continue;
    }

    registered.push({ name: tool.name, result: outcome.result });
  }

  const status: WebMcpStatus = {
    supported: true,
    surface: detection.surface,
    registeredCount: registered.length,
  };

  let unregistered = false;
  const unregister = () => {
    if (unregistered) {
      return;
    }
    unregistered = true;

    for (const record of registered) {
      if (typeof host.unregisterTool === "function") {
        try {
          host.unregisterTool(record.name);
        } catch {
          // Older host drafts may throw while tearing down registrations.
        }
      }
      disposeRegistration(record.result);
    }
    registered.length = 0;
  };

  return { status, unregister };
}

// Returns an inert handle when the browser exposes no WebMCP surface.
function createUnsupportedHandle(): WebMcpHandle {
  return {
    status: {
      supported: false,
      surface: NO_SURFACE,
      registeredCount: 0,
    },
    unregister: () => {},
  };
}

// Uses the explicitly provided test/browser target when present and otherwise
// reads globals lazily so Node and SSR environments never fail at import time.
function resolveTarget(target?: WebMcpTarget): {
  documentEnv: unknown;
  windowEnv: unknown;
  navigatorEnv: unknown;
} {
  if (target !== undefined && target !== null) {
    return {
      documentEnv: target.document,
      windowEnv: target.window,
      navigatorEnv: target.navigator,
    };
  }

  return {
    documentEnv: readGlobal("document"),
    windowEnv: readGlobal("window"),
    navigatorEnv: readGlobal("navigator"),
  };
}

// Reads a global property without assuming the global object or its getters
// are well behaved.
function readGlobal(name: string): unknown {
  try {
    return (globalThis as unknown as Record<string, unknown>)[name];
  } catch {
    return undefined;
  }
}

// Reads one property from a candidate object, treating accessor failures as
// absent values.
function readProperty(container: unknown, key: string): unknown {
  if (typeof container !== "object" || container === null) {
    return undefined;
  }
  try {
    return (container as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

// Narrows a candidate to a WebMCP host while keeping the original object so
// method calls retain their native `this` binding.
function asWebMcpHost(candidate: unknown): WebMcpHost | null {
  if (typeof candidate !== "object" || candidate === null) {
    return null;
  }
  const registerTool = readProperty(candidate, REGISTER_TOOL_PROPERTY);
  if (typeof registerTool !== "function") {
    return null;
  }
  return candidate as WebMcpHost;
}

// Builds the MCP-compatible tool descriptor, wrapping registry execution into
// content blocks and reporting thrown errors as isError results.
function buildToolRegistration(
  options: RegisterWebMcpOptions,
  tool: WaybookToolDefinition,
): WebMcpToolRegistration {
  const execute = async (args: unknown): Promise<WebMcpToolResult> => {
    try {
      const ownerName = options.getOwnerName?.()?.trim() || undefined;
      const defaultAgentName = options.defaultAgentName?.trim() || undefined;
      const result = await executeWaybookTool(
        {
          store: options.store,
          vault: options.vault ?? defaultVaultBackend,
          ...(options.sync === undefined ? {} : { sync: options.sync }),
          ...(defaultAgentName !== undefined
            ? { defaultAgentName }
            : ownerName !== undefined
              ? { defaultAgentName: "Browser agent" }
              : {}),
          ...(ownerName === undefined ? {} : { ownerName }),
          onMutation: options.onMutation,
        },
        tool.name,
        args,
      );
      const text = JSON.stringify(result) ?? EMPTY_JSON_TEXT;
      return {
        content: [{ type: TEXT_CONTENT_TYPE, text }],
      };
    } catch (error) {
      const message = errorMessage(error);
      const text = message.toLowerCase().includes("stale revision")
        ? `${message}${STALE_REVISION_HINT}`
        : message;
      return {
        content: [{ type: TEXT_CONTENT_TYPE, text }],
        isError: true,
      };
    }
  };

  const registration: WebMcpToolRegistration = {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    execute,
  };

  const annotations = buildAnnotations(tool);
  if (annotations !== undefined) {
    registration.annotations = annotations;
  }
  return registration;
}

// Collects annotation hints only when a tool actually declares at least one,
// matching the draft's optional annotations field.
function buildAnnotations(tool: WaybookToolDefinition): WebMcpToolAnnotations | undefined {
  const annotations: WebMcpToolAnnotations = {};
  if (tool.readOnlyHint !== undefined) {
    annotations.readOnlyHint = tool.readOnlyHint;
  }
  if (tool.consequentialHint !== undefined) {
    annotations.consequentialHint = tool.consequentialHint;
  }
  if (tool.destructiveHint !== undefined) {
    annotations.destructiveHint = tool.destructiveHint;
  }
  if (tool.openWorldHint !== undefined) {
    annotations.openWorldHint = tool.openWorldHint;
  }
  if (Object.keys(annotations).length === 0) {
    return undefined;
  }
  return annotations;
}

// Attempts registration with annotations first and retries the plain
// descriptor once when a browser draft rejects the optional field.
function registerWithAnnotationsFallback(
  host: WebMcpHost,
  registration: WebMcpToolRegistration,
): RegistrationOutcome {
  try {
    return { ok: true, result: host.registerTool(registration) };
  } catch {
    if (registration.annotations === undefined) {
      return { ok: false };
    }
  }

  try {
    return {
      ok: true,
      result: host.registerTool(stripAnnotations(registration)),
    };
  } catch {
    return { ok: false };
  }
}

// Creates the minimal descriptor accepted by older WebMCP hosts.
function stripAnnotations(registration: WebMcpToolRegistration): WebMcpToolRegistration {
  return {
    name: registration.name,
    description: registration.description,
    inputSchema: registration.inputSchema,
    execute: registration.execute,
  };
}

// Disposes whatever registration token a host returned: a disposer function,
// an AbortController, an object with dispose/unregister, or a promise of one.
function disposeRegistration(result: unknown): void {
  if (typeof result === "function") {
    invokeWithThis(result, undefined);
    return;
  }
  if (typeof result !== "object" || result === null) {
    return;
  }

  const then = readProperty(result, PROMISE_THEN_PROPERTY);
  if (typeof then === "function") {
    try {
      void (then as Function).call(
        result,
        (resolved: unknown) => {
          disposeRegistration(resolved);
        },
        () => {},
      );
    } catch {
      // A rejected registration promise leaves nothing to dispose.
    }
    return;
  }

  for (const methodName of DISPOSER_METHOD_NAMES) {
    const method = readProperty(result, methodName);
    if (typeof method === "function") {
      invokeWithThis(method, result);
      return;
    }
  }
}

// Calls a disposer or host method with an explicit receiver, swallowing draft
// teardown errors so unregister always finishes.
function invokeWithThis(fn: unknown, receiver: unknown): void {
  if (typeof fn !== "function") {
    return;
  }
  try {
    (fn as Function).call(receiver);
  } catch {
    // Teardown errors must not interrupt unregistering the remaining tools.
  }
}

// Extracts a human-readable message from any thrown value.
function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
