export type CommandGroup = "Add" | "Navigate" | "Explore" | "Trip" | "View";

export type CommandId =
  | "add-day"
  | "add-bucket"
  | "add-compare"
  | "add-flight"
  | "add-stay"
  | "add-note"
  | "paste-import"
  | "focus-show-all"
  | "mode-plan"
  | "mode-travel"
  | "open-history"
  | "open-maybe"
  | "try-berlin"
  | "try-amsterdam"
  | "save-checkpoint"
  | "open-settings"
  | "open-field-guide"
  | "open-readiness"
  | "open-budget"
  | "open-share"
  | "open-passport"
  | "optimize-route"
  | "open-agent"
  | "export-ics"
  | "export-gpx"
  | "print-dossier"
  | "export-json"
  | "toggle-theme"
  | "toggle-map-mode"
  | "toggle-flights";

export interface WaybookCommand {
  id: CommandId;
  title: string;
  subtitle: string;
  group: CommandGroup;
  emoji: string;
  keywords: readonly string[];
  shortcut?: string;
  slash?: boolean;
  requiresTrip: boolean;
}

export const WAYBOOK_COMMANDS: readonly WaybookCommand[] = [
  {
    id: "add-day",
    title: "Add day",
    subtitle: "Insert a new day at the end of the outline",
    group: "Add",
    emoji: "📅",
    keywords: ["day", "new day", "insert day", "calendar", "itinerary"],
    slash: true,
    requiresTrip: true,
  },
  {
    id: "add-bucket",
    title: "Add idea bucket",
    subtitle: "Collect unscheduled ideas in a bucket list",
    group: "Add",
    emoji: "💡",
    keywords: ["bucket", "idea", "ideas", "backlog", "someday", "wishlist"],
    slash: true,
    requiresTrip: true,
  },
  {
    id: "add-compare",
    title: "Add comparison",
    subtitle: "Weigh shortlisted options side by side",
    group: "Add",
    emoji: "⚖️",
    keywords: ["compare", "comparison", "options", "shortlist", "versus", "vs"],
    slash: true,
    requiresTrip: true,
  },
  {
    id: "add-flight",
    title: "Add flight",
    subtitle: "Add a flight segment with times and endpoints",
    group: "Add",
    emoji: "✈️",
    keywords: ["flight", "flights", "fly", "plane", "airport", "airline", "transport"],
    slash: true,
    requiresTrip: true,
  },
  {
    id: "add-stay",
    title: "Add stay",
    subtitle: "Add lodging nights at a place",
    group: "Add",
    emoji: "🛏️",
    keywords: ["stay", "hotel", "lodging", "accommodation", "sleep", "night", "nights", "hostel"],
    slash: true,
    requiresTrip: true,
  },
  {
    id: "add-note",
    title: "Add note",
    subtitle: "Write a freeform note on the trip",
    group: "Add",
    emoji: "📝",
    keywords: ["note", "memo", "journal", "text", "write", "remember"],
    slash: true,
    requiresTrip: true,
  },
  {
    id: "paste-import",
    title: "Paste / import text…",
    subtitle: "Turn itineraries, bookings, or map links into a suggestion card",
    group: "Add",
    emoji: "📋",
    keywords: [
      "paste",
      "import",
      "quick import",
      "magic",
      "itinerary",
      "booking",
      "flight",
      "hotel",
      "maps",
      "links",
      "url",
      "text",
    ],
    requiresTrip: true,
  },
  {
    id: "focus-show-all",
    title: "Show whole trip",
    subtitle: "Fit every stop and day onto the map",
    group: "Navigate",
    emoji: "🗺️",
    keywords: ["show all", "fit", "overview", "zoom", "whole trip", "focus", "reset view"],
    shortcut: "Shift+F",
    requiresTrip: true,
  },
  {
    id: "mode-plan",
    title: "Plan mode",
    subtitle: "Switch to the editable trip outline",
    group: "Navigate",
    emoji: "📋",
    keywords: ["plan", "outline", "edit", "itinerary", "notebook"],
    shortcut: "Ctrl+1",
    requiresTrip: true,
  },
  {
    id: "mode-travel",
    title: "Travel day mode",
    subtitle: "Switch to the day-by-day travel view",
    group: "Navigate",
    emoji: "🧳",
    keywords: ["travel", "travel day", "today", "day view", "on the road"],
    shortcut: "Ctrl+2",
    requiresTrip: true,
  },
  {
    id: "open-history",
    title: "Open history",
    subtitle: "Checkpoints, branches, and version history",
    group: "Trip",
    emoji: "🕘",
    keywords: ["history", "undo", "branches", "checkpoints", "timeline", "versions"],
    shortcut: "Ctrl+H",
    requiresTrip: true,
  },
  {
    id: "open-maybe",
    title: "Try a maybe city",
    subtitle: "Preview a detour on the map before changing your plan",
    group: "Explore",
    emoji: "🧭",
    keywords: [
      "maybe",
      "detour",
      "what if",
      "city",
      "try",
      "explore",
      "scenario",
      "branch",
      "option",
    ],
    slash: true,
    requiresTrip: true,
  },
  {
    id: "try-berlin",
    title: "Try Berlin",
    subtitle: "Preview Berlin as a detour on your trip",
    group: "Explore",
    emoji: "🥨",
    keywords: ["berlin", "detour", "maybe", "germany", "what if", "branch"],
    slash: true,
    requiresTrip: false,
  },
  {
    id: "try-amsterdam",
    title: "Try Amsterdam",
    subtitle: "Preview Amsterdam as a detour on your trip",
    group: "Explore",
    emoji: "🚲",
    keywords: ["amsterdam", "detour", "maybe", "netherlands", "canals", "what if", "branch"],
    slash: true,
    requiresTrip: false,
  },
  {
    id: "save-checkpoint",
    title: "Save checkpoint",
    subtitle: "Snapshot the current trip in history",
    group: "Trip",
    emoji: "🔖",
    keywords: ["checkpoint", "snapshot", "save", "version", "restore", "history"],
    shortcut: "Ctrl+S",
    slash: true,
    requiresTrip: true,
  },
  {
    id: "open-settings",
    title: "Trip settings",
    subtitle: "Rename the trip, set dates and base currency",
    group: "Trip",
    emoji: "⚙️",
    keywords: ["settings", "preferences", "currency", "rename", "dates", "configure"],
    shortcut: "Ctrl+,",
    requiresTrip: true,
  },
  {
    id: "open-field-guide",
    title: "Country & safety guide",
    subtitle: "Offline emergency numbers, plugs, phrases, and allergy card",
    group: "Trip",
    emoji: "🛡️",
    keywords: [
      "country",
      "guide",
      "emergency",
      "safety",
      "allergy",
      "dietary",
      "medical",
      "card",
      "plugs",
      "water",
      "phrases",
      "offline",
    ],
    requiresTrip: true,
  },
  {
    id: "open-readiness",
    title: "Prep, packing & reality check",
    subtitle: "Booking deadlines, pre-trip tasks, packing list, and closed-day audit",
    group: "Trip",
    emoji: "✅",
    keywords: [
      "prep",
      "packing",
      "checklist",
      "booking",
      "radar",
      "deadline",
      "alarms",
      "reality",
      "check",
      "closed",
      "hours",
      "verified",
      "readiness",
    ],
    requiresTrip: true,
  },
  {
    id: "open-budget",
    title: "Budget & group split",
    subtitle: "Track actual spend, group balances, and settle-ups",
    group: "Trip",
    emoji: "💸",
    keywords: [
      "budget",
      "spend",
      "expenses",
      "cost",
      "split",
      "group",
      "settle",
      "owe",
      "actual",
      "travelers",
    ],
    requiresTrip: true,
  },
  {
    id: "open-share",
    title: "Share & Passport",
    subtitle: "Share a live link, read-only snapshot, or passport card",
    group: "Trip",
    emoji: "🔗",
    keywords: ["share", "sync", "link", "snapshot", "readonly", "read-only", "invite", "passport"],
    requiresTrip: true,
  },
  {
    id: "open-passport",
    title: "Waybook Passport card",
    subtitle: "Export a 1200×630 shareable route card image",
    group: "Trip",
    emoji: "🪪",
    keywords: ["passport", "card", "route", "share", "image", "png", "svg", "export", "summary"],
    requiresTrip: true,
  },
  {
    id: "optimize-route",
    title: "Optimize day route",
    subtitle: "Suggest a shorter stop order around timed and booked anchors",
    group: "Trip",
    emoji: "🗺️",
    keywords: ["optimize", "route", "order", "reorder", "walking", "distance", "backtracking"],
    requiresTrip: true,
  },
  {
    id: "open-agent",
    title: "Open agent panel",
    subtitle: "Review JSON batches and agent tools",
    group: "Trip",
    emoji: "✨",
    keywords: ["agent", "json", "api", "automation", "batch", "tools", "mcp"],
    shortcut: "Ctrl+J",
    requiresTrip: true,
  },
  {
    id: "export-ics",
    title: "Export calendar (.ics)",
    subtitle: "Download scheduled stops as an RFC 5545 calendar file",
    group: "Trip",
    emoji: "📅",
    keywords: ["export", "ics", "calendar", "apple calendar", "google calendar", "download"],
    requiresTrip: true,
  },
  {
    id: "export-gpx",
    title: "Export map route (.gpx)",
    subtitle: "Download waypoints and routes for Organic Maps or GPX apps",
    group: "Trip",
    emoji: "🗺️",
    keywords: ["export", "gpx", "map", "organic maps", "offline", "waypoints", "route"],
    requiresTrip: true,
  },
  {
    id: "print-dossier",
    title: "Print / Save PDF dossier",
    subtitle: "Print an offline itinerary, confirmations, and emergency sheet",
    group: "Trip",
    emoji: "🖨️",
    keywords: ["print", "pdf", "dossier", "offline", "backup", "paper", "export"],
    requiresTrip: true,
  },
  {
    id: "export-json",
    title: "Export JSON",
    subtitle: "Download a backup of the current trip",
    group: "Trip",
    emoji: "📤",
    keywords: ["export", "download", "backup", "json", "save file", "copy"],
    requiresTrip: true,
  },
  {
    id: "toggle-theme",
    title: "Toggle theme",
    subtitle: "Switch between light and dark appearance",
    group: "View",
    emoji: "🌗",
    keywords: ["theme", "dark", "light", "appearance", "night"],
    shortcut: "Shift+D",
    requiresTrip: false,
  },
  {
    id: "toggle-map-mode",
    title: "Toggle map style",
    subtitle: "Switch between street tiles and offline atlas",
    group: "View",
    emoji: "🧭",
    keywords: ["map", "street", "offline", "atlas", "tiles", "map mode"],
    shortcut: "Shift+M",
    requiresTrip: true,
  },
  {
    id: "toggle-flights",
    title: "Toggle flights",
    subtitle: "Show or hide flight paths on the map",
    group: "View",
    emoji: "🛫",
    keywords: ["flights", "flight", "air", "paths", "arcs", "show", "hide"],
    shortcut: "Shift+L",
    requiresTrip: true,
  },
];

// The flights toggle only makes sense when the trip actually contains flights.
const FLIGHTS_TOGGLE_ID: CommandId = "toggle-flights";

const QUERY_SEPARATOR = /[\s_-]+/;
const WHITESPACE = /\s/;
const WORD_CHAR = /[\p{L}\p{N}]/u;
const SLASH_CHAR = "/";

// Field weights ensure a title hit outranks a keyword or subtitle hit.
const TITLE_WEIGHT = 14;
const KEYWORD_WEIGHT = 8;
const GROUP_WEIGHT = 6;
const SUBTITLE_WEIGHT = 3;

// Match tiers within a single field, from strongest to weakest.
const EXACT_TIER = 8;
const PREFIX_TIER = 6;
const WORD_PREFIX_TIER = 5;
const SUBSTRING_TIER = 3;
const SUBSEQUENCE_TIER = 1;

interface ScoredCommand {
  command: WaybookCommand;
  score: number;
  index: number;
}

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && WORD_CHAR.test(char);
}

// Reports whether a token starts at a word boundary somewhere inside the field.
function hasWordPrefix(haystack: string, token: string): boolean {
  let searchFrom = 0;
  while (searchFrom <= haystack.length - token.length) {
    const index = haystack.indexOf(token, searchFrom);
    if (index === -1) {
      return false;
    }
    if (!isWordChar(haystack[index - 1])) {
      return true;
    }
    searchFrom = index + 1;
  }
  return false;
}

// Matches every token character in order, allowing gaps between characters.
function isSubsequence(token: string, haystack: string): boolean {
  let tokenIndex = 0;
  for (const char of haystack) {
    if (char !== token[tokenIndex]) {
      continue;
    }
    tokenIndex += 1;
    if (tokenIndex === token.length) {
      return true;
    }
  }
  return tokenIndex === token.length;
}

function tierForField(haystack: string, token: string, allowSubsequence: boolean): number | null {
  if (haystack === token) {
    return EXACT_TIER;
  }
  if (haystack.startsWith(token)) {
    return PREFIX_TIER;
  }
  if (hasWordPrefix(haystack, token)) {
    return WORD_PREFIX_TIER;
  }
  if (haystack.includes(token)) {
    return SUBSTRING_TIER;
  }
  if (allowSubsequence && isSubsequence(token, haystack)) {
    return SUBSEQUENCE_TIER;
  }
  return null;
}

function scoreField(
  field: string,
  token: string,
  weight: number,
  allowSubsequence = true,
): number | null {
  const tier = tierForField(field.toLowerCase(), token, allowSubsequence);
  if (tier === null) {
    return null;
  }
  return tier * weight;
}

function bestKeywordScore(command: WaybookCommand, token: string): number | null {
  let best: number | null = null;
  for (const keyword of command.keywords) {
    const score = scoreField(keyword, token, KEYWORD_WEIGHT);
    if (score === null) {
      continue;
    }
    if (best === null || score > best) {
      best = score;
    }
  }
  return best;
}

function bestTokenScore(command: WaybookCommand, token: string): number | null {
  const candidates = [
    scoreField(command.title, token, TITLE_WEIGHT),
    scoreField(command.group, token, GROUP_WEIGHT),
    scoreField(command.subtitle, token, SUBTITLE_WEIGHT, false),
    bestKeywordScore(command, token),
  ];
  let best: number | null = null;
  for (const score of candidates) {
    if (score === null) {
      continue;
    }
    if (best === null || score > best) {
      best = score;
    }
  }
  return best;
}

function scoreCommand(command: WaybookCommand, tokens: readonly string[]): number | null {
  let total = 0;
  for (const token of tokens) {
    const score = bestTokenScore(command, token);
    if (score === null) {
      return null;
    }
    total += score;
  }
  return total;
}

function tokenizeQuery(query: string): string[] {
  return query
    .trim()
    .toLowerCase()
    .split(QUERY_SEPARATOR)
    .filter((token) => {
      return token.length > 0;
    });
}

function isAvailable(
  command: WaybookCommand,
  context: { hasTrip: boolean; slashOnly?: boolean; hasFlights?: boolean },
): boolean {
  if (context.slashOnly === true && command.slash !== true) {
    return false;
  }
  if (!context.hasTrip && command.requiresTrip) {
    return false;
  }
  if (context.hasFlights === false && command.id === FLIGHTS_TOGGLE_ID) {
    return false;
  }
  return true;
}

// Ranked, case-insensitive command search across title, subtitle, keywords and group.
export function filterCommands(
  query: string,
  context: { hasTrip: boolean; slashOnly?: boolean; hasFlights?: boolean },
): WaybookCommand[] {
  const available = WAYBOOK_COMMANDS.filter((command) => {
    return isAvailable(command, context);
  }).map((command, index): ScoredCommand => {
    return { command, score: 0, index };
  });

  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) {
    return available.map((entry) => {
      return entry.command;
    });
  }

  const scored: ScoredCommand[] = [];
  for (const entry of available) {
    const score = scoreCommand(entry.command, tokens);
    if (score === null) {
      continue;
    }
    scored.push({ command: entry.command, score, index: entry.index });
  }

  scored.sort((left, right) => {
    if (right.score !== left.score) {
      return right.score - left.score;
    }
    return left.index - right.index;
  });
  return scored.map((entry) => {
    return entry.command;
  });
}

// Finds a "/" slash query ending at the cursor, skipping URLs and mid-token fractions.
export function detectSlashQuery(
  text: string,
  cursor: number,
): { start: number; end: number; query: string } | null {
  if (!Number.isFinite(cursor)) {
    return null;
  }
  const end = Math.max(0, Math.min(Math.floor(cursor), text.length));
  if (end === 0) {
    return null;
  }

  let start = end;
  while (start > 0 && !WHITESPACE.test(text[start - 1])) {
    start -= 1;
  }
  if (start === end) {
    return null;
  }
  if (text[start] !== SLASH_CHAR) {
    return null;
  }

  const query = text.slice(start + 1, end);
  // Double slashes and embedded paths such as "//host" or "/a/b" are not commands.
  if (query.includes(SLASH_CHAR)) {
    return null;
  }
  return { start, end, query };
}
