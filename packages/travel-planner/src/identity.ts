// Pure helpers for local person/device identity and named agent attribution.
// Runs identically in browsers, Node, and Cloudflare Workers without importing
// UI frameworks or Node built-ins.

export const IDENTITY_STORAGE_KEY = "waybook:identity";

const MAX_IDENTITY_FIELD_LENGTH = 40;
const WHITESPACE_RUN_PATTERN = /\s+/g;
const DEFAULT_AGENT_LABEL = "Agent";
const TRAILING_S_PATTERN = /s$/i;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface DeviceIdentity {
  readonly personName: string;
  readonly deviceName: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Trims, collapses internal whitespace runs, and caps length at 40 characters.
export function sanitizeIdentityField(value: string): string {
  return value
    .trim()
    .replace(WHITESPACE_RUN_PATTERN, " ")
    .slice(0, MAX_IDENTITY_FIELD_LENGTH)
    .trim();
}

// Produces a concise human-readable device label from UA/platform metadata.
export function detectDefaultDeviceName(userAgent?: string, platform?: string): string {
  const nav = typeof navigator !== "undefined" ? navigator : undefined;
  const ua = userAgent ?? nav?.userAgent ?? "";
  const plat = platform ?? nav?.platform ?? "";

  if (/iPhone/i.test(ua) || /iPhone/i.test(plat)) {
    return "iPhone";
  }
  if (/iPad/i.test(ua) || /iPad/i.test(plat)) {
    return "iPad";
  }
  if (
    userAgent === undefined &&
    platform === undefined &&
    /^Mac/i.test(plat) &&
    typeof nav?.maxTouchPoints === "number" &&
    nav.maxTouchPoints > 1
  ) {
    return "iPad";
  }
  if (/Android/i.test(ua)) {
    return /Mobile/i.test(ua) ? "Android phone" : "Android tablet";
  }
  if (/Macintosh|Mac OS X/i.test(ua) || /^Mac/i.test(plat)) {
    return "Mac";
  }
  if (/Windows|Win32|Win64/i.test(ua) || /^Win/i.test(plat)) {
    return "Windows PC";
  }
  if (/CrOS|Linux/i.test(ua) || /Linux/i.test(plat)) {
    return "Linux PC";
  }
  return "Browser";
}

// Formats a human actor label: "Sam · iPhone", "Sam", "iPhone", or undefined.
export function formatHumanActorLabel(
  identity: Partial<DeviceIdentity> | null | undefined,
): string | undefined {
  if (!identity) {
    return undefined;
  }
  const personName =
    typeof identity.personName === "string" ? sanitizeIdentityField(identity.personName) : "";
  const deviceName =
    typeof identity.deviceName === "string" ? sanitizeIdentityField(identity.deviceName) : "";
  if (personName !== "" && deviceName !== "") {
    return `${personName} · ${deviceName}`;
  }
  if (personName !== "") {
    return personName;
  }
  if (deviceName !== "") {
    return deviceName;
  }
  return undefined;
}

// Formats a named agent label with optional owner possessive, avoiding double-prefixing.
export function formatAgentActorLabel(agentName?: string, ownerName?: string): string {
  const base = (agentName ?? "").trim().replace(WHITESPACE_RUN_PATTERN, " ") || DEFAULT_AGENT_LABEL;
  const owner = typeof ownerName === "string" ? sanitizeIdentityField(ownerName) : "";
  if (owner === "") {
    return base;
  }

  const baseLower = base.toLowerCase();
  const ownerLower = owner.toLowerCase();
  if (
    baseLower.startsWith(`${ownerLower}'s `) ||
    baseLower.startsWith(`${ownerLower}' `) ||
    baseLower.startsWith(`${ownerLower} `)
  ) {
    return base;
  }

  const possessive = TRAILING_S_PATTERN.test(owner) ? `${owner}'` : `${owner}'s`;
  return `${possessive} ${base}`;
}

function readRawStoredIdentity(storage: StorageLike | null | undefined): {
  personName?: string;
  deviceName?: string;
} {
  if (!storage) {
    return {};
  }
  try {
    const raw = storage.getItem(IDENTITY_STORAGE_KEY);
    if (raw === null) {
      return {};
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainObject(parsed)) {
      return {};
    }
    return {
      ...(typeof parsed.personName === "string"
        ? { personName: sanitizeIdentityField(parsed.personName) }
        : {}),
      ...(typeof parsed.deviceName === "string"
        ? { deviceName: sanitizeIdentityField(parsed.deviceName) }
        : {}),
    };
  } catch {
    return {};
  }
}

// Reads persisted device identity from storage, using fallbackDevice only when
// stored deviceName is absent. personName defaults to "".
export function readDeviceIdentity(
  storage: StorageLike | null | undefined,
  fallbackDevice?: string,
): DeviceIdentity {
  const stored = readRawStoredIdentity(storage);
  const defaultDevice = sanitizeIdentityField(fallbackDevice ?? detectDefaultDeviceName());
  return {
    personName: stored.personName ?? "",
    deviceName: stored.deviceName !== undefined ? stored.deviceName : defaultDevice,
  };
}

// Persists sanitized device identity and optionally keeps voterStorageKey in sync
// when it was empty or matched the previously stored personName.
export function writeDeviceIdentity(
  storage: StorageLike | null | undefined,
  identity: Partial<DeviceIdentity>,
  voterStorageKey?: string,
): DeviceIdentity {
  const previousRaw = readRawStoredIdentity(storage);
  const previousPerson = previousRaw.personName ?? "";
  const previousDevice =
    previousRaw.deviceName !== undefined
      ? previousRaw.deviceName
      : sanitizeIdentityField(detectDefaultDeviceName());

  const next: DeviceIdentity = {
    personName:
      identity.personName !== undefined
        ? sanitizeIdentityField(identity.personName)
        : previousPerson,
    deviceName:
      identity.deviceName !== undefined
        ? sanitizeIdentityField(identity.deviceName)
        : previousDevice,
  };

  if (!storage) {
    return next;
  }

  try {
    storage.setItem(IDENTITY_STORAGE_KEY, JSON.stringify(next));
    if (voterStorageKey !== undefined && voterStorageKey !== "" && next.personName !== "") {
      const currentVoter = (storage.getItem(voterStorageKey) ?? "").trim();
      if (currentVoter === "" || currentVoter === previousPerson) {
        storage.setItem(voterStorageKey, next.personName);
      }
    }
  } catch {
    // Ignore storage quota or private browsing errors.
  }

  return next;
}
