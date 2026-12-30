import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

export enum ReceiverVariable {
  ListenHost = "SUPERNOTE_RECEIVER_LISTEN_HOST",
  Port = "SUPERNOTE_RECEIVER_PORT",
  StateDirectory = "STATE_DIRECTORY",
  BridgeApiURL = "SUPERNOTE_RECEIVER_BRIDGE_API_URL",
  WebhookSecretFile = "SUPERNOTE_RECEIVER_WEBHOOK_SECRET_FILE",
  AgentTokenFile = "SUPERNOTE_RECEIVER_AGENT_TOKEN_FILE",
  OpenCodeURL = "SUPERNOTE_RECEIVER_OPENCODE_URL",
  OpenCodePasswordFile = "SUPERNOTE_RECEIVER_OPENCODE_PASSWORD_FILE",
  SessionDirectory = "SUPERNOTE_RECEIVER_SESSION_DIRECTORY",
  Model = "SUPERNOTE_RECEIVER_MODEL",
}

const DEFAULT_LISTEN_HOST = "127.0.0.1";
const DEFAULT_PORT = 18093;
const DEFAULT_OPENCODE_URL = "http://127.0.0.1:4096";
const MIN_PORT = 0;
const MAX_PORT = 65_535;
const PORT_PATTERN = /^\d{1,5}$/;
const MODEL_SEPARATOR = "/";
const VARIANT_SEPARATOR = "#";
const ALLOWED_URL_PROTOCOLS = ["http:", "https:"];

export interface ModelSelection {
  providerID: string;
  id: string;
  variant?: string;
}

export interface ReceiverConfig {
  listenHost: string;
  port: number;
  stateDirectory: string;
  bridgeApiURL: string;
  webhookSecret: string;
  agentToken: string;
  openCodeURL: string;
  openCodePassword: string;
  sessionDirectory: string;
  model: ModelSelection | null;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

type Environment = Readonly<Record<string, string | undefined>>;
type SecretReader = (path: string) => string;

function defaultSecretReader(path: string): string {
  return readFileSync(path, "utf8");
}

function rawValue(env: Environment, name: ReceiverVariable): string {
  return env[name] ?? "";
}

function requiredValue(env: Environment, name: ReceiverVariable): string {
  const value = rawValue(env, name);
  if (value.trim() === "") {
    throw new ConfigError(`${name} is required`);
  }
  return value;
}

function readSecret(
  env: Environment,
  name: ReceiverVariable,
  readSecretFile: SecretReader,
): string {
  const path = requiredValue(env, name).trim();

  let contents: string;
  try {
    contents = readSecretFile(path);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`${name} could not be read: ${reason}`);
  }

  const secret = contents.trim();
  if (secret === "") {
    throw new ConfigError(`${name} points at an empty secret`);
  }
  return secret;
}

function httpURL(
  name: ReceiverVariable,
  value: string,
  fallback: string,
): string {
  const candidate = value.trim() === "" ? fallback : value.trim();

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new ConfigError(`${name} is not a valid URL: ${candidate}`);
  }
  if (!ALLOWED_URL_PROTOCOLS.includes(parsed.protocol)) {
    throw new ConfigError(`${name} must use http or https: ${candidate}`);
  }

  // Callers append API paths to the base URL, so a trailing slash would
  // produce a double slash.
  return candidate.replace(/\/+$/, "");
}

function portNumber(env: Environment): number {
  const raw = rawValue(env, ReceiverVariable.Port).trim();
  if (raw === "") {
    return DEFAULT_PORT;
  }
  if (!PORT_PATTERN.test(raw)) {
    throw new ConfigError(
      `${ReceiverVariable.Port} must be a number between ${MIN_PORT} and ${MAX_PORT}: ${raw}`,
    );
  }

  const port = Number(raw);
  if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) {
    throw new ConfigError(
      `${ReceiverVariable.Port} must be a number between ${MIN_PORT} and ${MAX_PORT}: ${raw}`,
    );
  }
  return port;
}

function modelSelection(env: Environment): ModelSelection | null {
  const raw = rawValue(env, ReceiverVariable.Model).trim();
  if (raw === "") {
    return null;
  }

  // The model is `provider/model`, with an optional `#variant` suffix.
  const variantIndex = raw.indexOf(VARIANT_SEPARATOR);
  const target = variantIndex === -1 ? raw : raw.slice(0, variantIndex);
  const variant = variantIndex === -1 ? "" : raw.slice(variantIndex + 1);

  const invalid = (): ConfigError =>
    new ConfigError(
      `${ReceiverVariable.Model} must look like provider/model[#variant]: ${raw}`,
    );
  if (/\s/.test(raw)) {
    throw invalid();
  }
  if (
    variantIndex !== -1 &&
    (variant === "" || variant.includes(VARIANT_SEPARATOR))
  ) {
    throw invalid();
  }

  const separator = target.indexOf(MODEL_SEPARATOR);
  if (separator <= 0 || separator === target.length - 1) {
    throw invalid();
  }
  if (target.indexOf(MODEL_SEPARATOR, separator + 1) !== -1) {
    throw invalid();
  }

  const providerID = target.slice(0, separator);
  const id = target.slice(separator + 1);
  if (variant === "") {
    return { providerID, id };
  }
  return { providerID, id, variant };
}

/**
 * Build the receiver configuration from systemd's environment. Secrets are
 * read from their files once at startup and never returned to a caller that
 * could log them.
 */
export function loadConfig(
  env: Environment,
  readSecretFile: SecretReader = defaultSecretReader,
): ReceiverConfig {
  const listenHost = rawValue(env, ReceiverVariable.ListenHost).trim();
  const stateDirectory = requiredValue(
    env,
    ReceiverVariable.StateDirectory,
  ).trim();
  const sessionDirectory = requiredValue(
    env,
    ReceiverVariable.SessionDirectory,
  ).trim();

  if (!isAbsolute(sessionDirectory)) {
    throw new ConfigError(
      `${ReceiverVariable.SessionDirectory} must be an absolute path: ${sessionDirectory}`,
    );
  }

  return {
    listenHost: listenHost === "" ? DEFAULT_LISTEN_HOST : listenHost,
    port: portNumber(env),
    stateDirectory,
    bridgeApiURL: httpURL(
      ReceiverVariable.BridgeApiURL,
      requiredValue(env, ReceiverVariable.BridgeApiURL),
      "",
    ),
    webhookSecret: readSecret(
      env,
      ReceiverVariable.WebhookSecretFile,
      readSecretFile,
    ),
    agentToken: readSecret(
      env,
      ReceiverVariable.AgentTokenFile,
      readSecretFile,
    ),
    openCodeURL: httpURL(
      ReceiverVariable.OpenCodeURL,
      rawValue(env, ReceiverVariable.OpenCodeURL),
      DEFAULT_OPENCODE_URL,
    ),
    openCodePassword: readSecret(
      env,
      ReceiverVariable.OpenCodePasswordFile,
      readSecretFile,
    ),
    sessionDirectory,
    model: modelSelection(env),
  };
}
