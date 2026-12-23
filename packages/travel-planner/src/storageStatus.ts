// Pure storage-safety hints for the PWA; no browser globals so the UI and tests can both call it.

const IOS_USER_AGENT_PATTERN = /iPad|iPhone|iPod/i;
const SAFARI_USER_AGENT_PATTERN = /Safari/i;
const NON_SAFARI_USER_AGENT_PATTERN =
  /Chrome|Chromium|CriOS|FxiOS|EdgiOS|Edg|OPR|Android/i;

export interface StorageEnvironment {
  userAgent?: string;
  platform?: string;
  maxTouchPoints?: number;
  standalone?: boolean;
  persisted?: boolean;
}

export type StorageSafetyLevel =
  | "persisted"
  | "warn-safari-tab"
  | "best-effort";

export interface StorageSafetyDescription {
  level: StorageSafetyLevel;
  shortLabel: string;
  advice: string;
}

// Checks the UA for iPhone, iPad, or iPod identifiers, plus iPadOS desktop-mode (MacIntel with touch).
export function isIosDevice(
  userAgent: string,
  platform?: string,
  maxTouchPoints?: number,
): boolean {
  if (IOS_USER_AGENT_PATTERN.test(userAgent)) {
    return true;
  }

  return platform === "MacIntel" && (maxTouchPoints ?? 0) > 1;
}

// Checks for WebKit Safari while excluding iOS browsers that also include the Safari token.
export function isSafariBrowser(userAgent: string): boolean {
  if (!SAFARI_USER_AGENT_PATTERN.test(userAgent)) {
    return false;
  }

  return !NON_SAFARI_USER_AGENT_PATTERN.test(userAgent);
}

// Chooses the storage warning shown in settings; persisted storage always wins over UA heuristics.
export function describeStorageSafety(
  env: StorageEnvironment,
): StorageSafetyDescription {
  if (env.persisted === true) {
    return {
      level: "persisted",
      shortLabel: "Persistent storage",
      advice:
        "Browser storage is protected from automatic eviction. Still export occasional backups.",
    };
  }

  const userAgent = env.userAgent ?? "";
  if (
    isIosDevice(userAgent, env.platform, env.maxTouchPoints) &&
    isSafariBrowser(userAgent) &&
    env.standalone !== true
  ) {
    return {
      level: "warn-safari-tab",
      shortLabel: "7-day Safari limit",
      advice:
        "Safari can clear tab storage after 7 days without a tap. Add to Home Screen or export a backup.",
    };
  }

  return {
    level: "best-effort",
    shortLabel: "On device · best-effort",
    advice:
      "Saved locally in this browser. Export backups or enable sync for multi-device safety.",
  };
}
