// Thin Node stdio JSON-RPC 2.0 adapter for the transport-agnostic Waybook
// tool registry. Supports newline-delimited messages over stdin/stdout.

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
import { WAYBOOK_TOOLS, executeWaybookTool } from "../src/toolRegistry.ts";
import type {
  WaybookSyncApi,
  WaybookToolApi,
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
const OWNER_ENV = "WAYBOOK_OWNER";
const AGENT_NAME_ENV = "WAYBOOK_AGENT_NAME";
const IDENTITY_FILE = "identity.json";
const PRIVATE_DIR_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const DEFAULT_FALLBACK_AGENT_NAME = "mcp-agent";
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;
const SUPPORTED_PROTOCOL_VERSION_SET: ReadonlySet<string> = new Set(SUPPORTED_PROTOCOL_VERSIONS);
const JSON_RPC_VERSION = "2.0";
const RPC_PARSE_ERROR = -32700;
const RPC_INVALID_REQUEST = -32600;
const RPC_METHOD_NOT_FOUND = -32601;
const RPC_INVALID_PARAMS = -32602;
const RPC_INTERNAL_ERROR = -32603;

const GUIDE_RESOURCE_URI = "waybook://guide/getting-started";
const BATCH_SCHEMA_RESOURCE_URI = "waybook://schema/batch-actions";
const TRIP_SUMMARY_TEMPLATE_URI = "waybook://trips/{tripId}/summary";
const TRIP_SUMMARY_URI_PREFIX = "waybook://trips/";
const TRIP_SUMMARY_URI_SUFFIX = "/summary";

const SERVER_INSTRUCTIONS = [
  "Read cheap: waybook_list_trips -> waybook_query_summary (avoid waybook_get_trip unless raw fields needed) -> waybook_get_day.",
  "Safety: on existing trips prefer waybook_propose_* & waybook_optimize_day_route; use waybook_apply_batch for new trips or explicit direct edits.",
  "Revisions: waybook_propose_* increments trip.revision — stage sequentially, threading revision forward; users accept cards in UI.",
  'Conventions: minor-unit costs (18500=185.00); "" clears optional strings; waybook_search_places (limit >= 3) before detours/venues; undated trips disable daylight, closed-day checks, booking deadlines & .ics.',
  "Branches: waybook_preview_detour -> waybook_preview_route_branch (splice keeps fromDayId & rejoinDayId, replaces between) -> waybook_apply_route_branch (auto-forks & switches activeBranch; waybook_checkout root for main) -> waybook_compare_branches.",
  `Exports: waybook_export_ics, waybook_export_gpx, waybook_export_trip. Help: waybook_describe (topic?) & ${GUIDE_RESOURCE_URI}.`,
].join(" ");

const STALE_REVISION_HINT =
  " Re-read the trip with waybook_query_summary (or waybook_list_trips) to get the latest revision.";
const UNKNOWN_TRIP_HINT = " Call waybook_list_trips to check available trip IDs.";
const UNKNOWN_ENTITY_HINT =
  " Call waybook_query_summary (or waybook_get_day / waybook_list_places) to inspect valid IDs.";
const UNKNOWN_BATCH_SCHEMA_HINT = ` Call waybook_describe with topic "batch" or read ${BATCH_SCHEMA_RESOURCE_URI} for valid ops and fields.`;
const UNKNOWN_ENTITY_ERROR_PATTERN =
  /\bunknown (?:day|entry|parent entry|beforeid (?:day|entry)|place|group|checklist item|proposal)\b/;

const GETTING_STARTED_GUIDE = `# Waybook Agent Handbook

## 1. Mental model & cheap reads
A Waybook trip contains \`days\`, \`entries\`, \`places\`, \`proposals\`, \`checklist\`, optional \`fxRates\`, and a monotonically increasing \`revision\`. Array order defines sibling order; entries without \`dayId\` live in the notebook.
- Always read cheaply first: \`waybook_list_trips\` -> \`waybook_query_summary\` -> \`waybook_get_day\` (or \`waybook_get_entries\` / \`waybook_list_places\`).
- Avoid \`waybook_get_trip\` unless you genuinely need every raw field across the entire trip.
- For quick lookups, read the live resource \`${TRIP_SUMMARY_TEMPLATE_URI}\`.

## 2. Choice Groups & votes
A \`group\` entry (\`kind: "group"\`) holds competing child options (\`parentId\` pointing to the group), such as alternative hotels or flights. Set \`activeOptionId\` to mark the chosen option, or leave it unset when comparing options so the user decides. Record traveler votes on options with \`votes\` (\`Record<voter, "up" | "veto">\`).

## 3. Safety ladder & revisions
- On existing user trips, prefer non-destructive proposal cards: \`waybook_propose_stay_options\`, \`waybook_propose_flight_options\`, \`waybook_propose_places\`, \`waybook_propose_checklist\`, \`waybook_propose_batch\`, and \`waybook_optimize_day_route\`. Users accept or dismiss cards in the UI.
- Reserve \`waybook_apply_batch\` for brand-new trips or explicit direct edits requested by the user. Run \`waybook_preview_batch\` first when changes are non-trivial.
- **Important:** \`waybook_propose_*\` increments \`trip.revision\`. Never fire multiple mutations in parallel with the same revision; run them sequentially and pass each returned \`revision\` into the next call.
- On stale revision errors, re-read with \`waybook_query_summary\` (or \`waybook_list_trips\`).

## 4. Provenance & venue grounding
- Call \`waybook_search_places\` (use \`limit >= 3\`) before adding detours or new venues so coordinates and existing trip places are grounded accurately.
- Attach provenance when proposing verified facts or external recommendations: \`verifiedAt\` (\`YYYY-MM-DD\`) and \`sources\` (\`[{ label, url }]\`). On places, record \`hoursNote\`, \`officialUrl\`, \`verifiedAt\`, and \`closedDays\` (\`0\`=Sun..6=Sat).

## 5. Dates, money, actual spend, group splits, FX & time zones
- Costs use **integer minor units** (e.g. \`18500\` = \`185.00\` USD/EUR; zero-decimal currencies like JPY use whole units).
- Set \`costCurrency\` and optionally \`fxRateFixed\` per entry, or maintain trip-level \`fxRates\` (\`1 unit foreign = rate units trip.currency\`).
- For actual spend and group splitting: declare \`travelers\` (\`[{ id, name }]\`) on the trip (returned in \`waybook_query_summary\`), then set \`actualCostMinor\`, \`paidBy\`, \`splitMode\` (\`"equal" | "exact" | "percent"\`), and \`splitAmong\` (\`[{ travelerId, amountMinor?, percent? }]\`) on entries.
- Inspect actual vs. planned spend, per-traveler balances, and simplified settle-up transfers with \`waybook_get_expenses\` (compact preview is also included in \`waybook_query_summary.spend\`).
- Pass \`""\` (empty string) to clear optional string fields in \`*.edit\` ops; pass \`null\` for \`fxRates\`, \`fieldCard\`, \`fxRateFixed\`, \`closedDays\`, \`quantity\`, \`actualCostMinor\`, \`travelers\`, \`splitAmong\`, or \`votes\`.
- Use IANA time zones (e.g. \`Asia/Tokyo\`, \`Europe/Belgrade\`) for \`zone\` / \`endZone\`.
- **Undated trips** (no \`startDate\` and no day \`date\`) disable daylight calculations, closed-day checks, booking deadlines, and \`.ics\` calendar events.

## 6. Branching & detours
- Explore alternatives safely: \`waybook_preview_detour\` -> \`waybook_preview_route_branch\` -> \`waybook_apply_route_branch\` -> \`waybook_compare_branches\`.
- In \`splice\` mode, \`fromDayId\` and \`rejoinDayId\` are **kept** and only the days strictly between them are replaced.
- \`waybook_apply_route_branch\` automatically forks a branch and switches \`activeBranch\` to it. Call \`waybook_checkout\` with the root node if you want to keep \`main\` active.
- Use \`waybook_checkpoint\`, \`waybook_fork_branch\`, \`waybook_get_history\`, and \`waybook_undo_last_agent\` for reversible experimentation.

## 7. Readiness & reality check
- Use \`waybook_get_gaps\` to inspect missing stays, missing legs, overlaps, clashes, and undecided Choice Groups.
- Use \`waybook_get_readiness\` and \`waybook_get_country_guide\` for prep, packing, and booking radar.
- Run \`waybook_reality_check\` to audit closed days, tight transfers, deadlines, and unverified details (use filters if available).

## 8. Identity & shared-trip attribution
- Set \`WAYBOOK_OWNER\` (e.g. \`Sam\`) and optionally \`WAYBOOK_AGENT_NAME\` (or start with \`--owner <name>\` / \`--agent-name <name>\`), or pass \`ownerName\` / \`agentName\` to \`waybook_join_trip\` / \`waybook_enable_sync\`.
- Waybook persists these in \`identity.json\` and composes your MCP client name with your owner name so shared-trip History clearly shows e.g. \`"Sam's Antigravity"\` or \`"Sam's Claude Code"\`.
- Revoking a shared room for everyone (\`waybook_disable_sync\` with \`revokeForEveryone: true\`) is cryptographically owner-only: the creating device binds an \`ownerToken\` hash on the relay at room creation, and only the owner (or a device paired via a co-owner link) can revoke or rotate the room. Guests can always disconnect locally without affecting other collaborators.

## 9. Passport stats, exports & backups
- \`waybook_get_passport\`: Waybook Passport stats (countries, cities, total route km, transport mode counts, booked percentage, and actual vs. planned spend).
- \`waybook_get_expenses\`: actual vs. planned spend summary, per-traveler balances, and simplified settle-up transfers.
- \`waybook_export_ics\`: calendar export (requires dated trip/days for events).
- \`waybook_export_gpx\`: GPX route/waypoints for maps and offline navigation.
- \`waybook_export_trip\`: full JSON backup (re-importable via \`waybook_import_trip\`).
- Full batch action schema & examples: \`${BATCH_SCHEMA_RESOURCE_URI}\` or \`waybook_describe\` (\`topic: "batch"\`).
`;

const BATCH_ACTIONS_SCHEMA = {
  description:
    "Canonical batch action reference for waybook_preview_batch, waybook_apply_batch, and waybook_propose_batch.",
  conventions: {
    costMinor:
      "Integer minor units (e.g. 18500 = 185.00). Use whole units for zero-decimal currencies like JPY.",
    clearOptionalString: 'Pass "" (empty string) to clear optional string fields in *.edit ops.',
    clearOptionalStructured:
      "Pass null to clear fxRates, fieldCard, fxRateFixed, closedDays (or []), quantity, actualCostMinor, travelers (or []), splitAmong (or []), or votes (or {}).",
    ids: "Non-empty safe string IDs (UUIDs recommended). References must exist in the trip or earlier in the same batch.",
    proposals:
      "proposal.add actions array must be non-empty and cannot contain proposal.add or proposal.dismiss.",
  },
  operations: [
    {
      op: "trip.edit",
      description: "Edit trip-level metadata.",
      required: ["fields"],
      optional: [],
      fields: {
        title: "string",
        currency: "ISO 4217 currency code",
        startDate: 'YYYY-MM-DD, or "" to clear',
        window: 'string, or "" to clear',
        source: 'string, or "" to clear',
        fxRates:
          'Record<ISO, { rate: number > 0, source: "manual" | "live", updatedAt: ISO timestamp }>, or null to clear',
        fieldCard:
          '{ category: "allergy" | "dietary" | "medical" | "emergency", headline: string, detail?: string }, or null to clear',
        travelers: "Array<{ id, name }>, or null/[] to clear",
      },
      example: {
        op: "trip.edit",
        fields: { title: "Kyoto in spring", startDate: "2026-04-01", currency: "JPY" },
      },
    },
    {
      op: "day.add",
      description: "Insert a day before beforeId, or append when omitted.",
      required: ["day"],
      optional: ["beforeId"],
      fields: {
        day: "{ id, title, date?, note?, kind?: 'day' | 'bucket', flex? }",
      },
      example: {
        op: "day.add",
        day: { id: "day-1", title: "Day 1 · Kyoto", date: "2026-04-01" },
      },
    },
    {
      op: "day.edit",
      description: "Edit day fields.",
      required: ["id", "fields"],
      optional: [],
      fields: {
        title: "string",
        date: 'YYYY-MM-DD, or "" to clear',
        note: 'string, or "" to clear',
        kind: "day | bucket",
        flex: 'string, or "" to clear',
      },
      example: {
        op: "day.edit",
        id: "day-1",
        fields: { title: "Day 1 · Higashiyama", note: "Wear walking shoes" },
      },
    },
    {
      op: "day.move",
      description: "Move a day before beforeId, or to the end when omitted.",
      required: ["id"],
      optional: ["beforeId"],
      example: { op: "day.move", id: "day-2", beforeId: "day-1" },
    },
    {
      op: "day.delete",
      description: "Delete a day; its entries move to the notebook.",
      required: ["id"],
      optional: [],
      example: { op: "day.delete", id: "day-2" },
    },
    {
      op: "entry.add",
      description: "Insert an entry before beforeId, or append to its day/notebook.",
      required: ["entry"],
      optional: ["beforeId"],
      fields: {
        entry:
          "{ id, kind: 'note'|'visit'|'stay'|'leg'|'meal'|'group', title, note?, dayId?, parentId?, placeId?, toPlaceId?, mode?, date?, time?, zone?, endDate?, endTime?, endZone?, number?, booked?, done?, isIdea?, costMinor?, costCurrency?, fxRateFixed?, actualCostMinor?, paidBy?, splitMode?, splitAmong?, votes?, source?, activeOptionId?, durationMin?, softTime?, bookBy?, cancelBy? }",
      },
      example: {
        op: "entry.add",
        entry: {
          id: "entry-1",
          kind: "visit",
          title: "Kiyomizu-dera",
          dayId: "day-1",
          placeId: "place-1",
          time: "09:00",
          durationMin: 90,
          costMinor: 500,
          costCurrency: "JPY",
        },
      },
    },
    {
      op: "entry.edit",
      description: "Edit entry fields. Use entry.move to change dayId/parentId/order.",
      required: ["id", "fields"],
      optional: [],
      fields: {
        kind: "note | visit | stay | leg | meal | group",
        title: "string",
        note: "string",
        placeId: 'Place ID, or "" to clear',
        toPlaceId: 'Place ID, or "" to clear',
        mode: 'walk | cycle | drive | train | flight | ferry | bus | other, or "" to clear',
        date: 'YYYY-MM-DD, or "" to clear',
        time: 'HH:mm, or "" to clear',
        softTime: 'string, or "" to clear',
        zone: 'IANA time zone, or "" to clear',
        endDate: 'YYYY-MM-DD, or "" to clear',
        endTime: 'HH:mm, or "" to clear',
        endZone: 'IANA time zone, or "" to clear',
        number: 'string, or "" to clear',
        booked: "boolean",
        done: "boolean",
        isIdea: "boolean",
        costMinor: "integer minor units",
        costCurrency: 'ISO currency code, or "" to clear',
        fxRateFixed: "number > 0, or null to clear",
        actualCostMinor: "non-negative integer minor units, or null to clear",
        paidBy: 'traveler ID, or "" to clear',
        splitMode: 'equal | exact | percent, or "" to clear',
        splitAmong: "Array<{ travelerId, amountMinor?, percent? }>, or null/[] to clear",
        votes: "Record<voter, 'up' | 'veto'>, or null/{} to clear",
        durationMin: "integer minutes",
        activeOptionId: 'child entry ID, or "" to clear',
        source: 'string, or "" to clear',
        bookBy: 'YYYY-MM-DD, or "" to clear',
        cancelBy: 'YYYY-MM-DD, or "" to clear',
      },
      example: {
        op: "entry.edit",
        id: "entry-1",
        fields: { booked: true, costMinor: 18500, costCurrency: "USD" },
      },
    },
    {
      op: "entry.move",
      description:
        "Move an entry and its subtree to another day/notebook, parent group, or position.",
      required: ["id"],
      optional: ["dayId", "parentId", "beforeId"],
      example: { op: "entry.move", id: "entry-1", dayId: "day-2", beforeId: "entry-2" },
    },
    {
      op: "entry.delete",
      description: "Delete an entry; its children are promoted to its placement.",
      required: ["id"],
      optional: [],
      example: { op: "entry.delete", id: "entry-1" },
    },
    {
      op: "place.add",
      description: "Add a trip-local place.",
      required: ["place"],
      optional: [],
      fields: {
        place:
          "{ id, name, address?, lat?, lon?, hoursNote?, officialUrl?, verifiedAt?, closedDays? }",
      },
      example: {
        op: "place.add",
        place: {
          id: "place-1",
          name: "Kiyomizu-dera",
          lat: 34.9949,
          lon: 135.785,
          closedDays: [],
          verifiedAt: "2026-04-01",
        },
      },
    },
    {
      op: "place.edit",
      description: "Edit a place.",
      required: ["id", "fields"],
      optional: [],
      fields: {
        name: "string",
        address: 'string, or "" to clear',
        lat: "number",
        lon: "number",
        hoursNote: 'string, or "" to clear',
        officialUrl: 'URL string, or "" to clear',
        verifiedAt: 'YYYY-MM-DD, or "" to clear',
        closedDays: "number[] (0=Sun..6=Sat), or [] / null to clear",
      },
      example: {
        op: "place.edit",
        id: "place-1",
        fields: { hoursNote: "06:00–18:00 daily", verifiedAt: "2026-04-01" },
      },
    },
    {
      op: "place.delete",
      description: "Delete a place and clear references to it from entries.",
      required: ["id"],
      optional: [],
      example: { op: "place.delete", id: "place-1" },
    },
    {
      op: "proposal.add",
      description: "Add an inline reviewable suggestion card containing non-proposal actions.",
      required: ["proposal"],
      optional: [],
      fields: {
        proposal:
          "{ id, authorLabel, title, rationale?, targetDayId?, createdAt, verifiedAt?, sources?, actions }",
      },
      example: {
        op: "proposal.add",
        proposal: {
          id: "prop-1",
          authorLabel: "assistant",
          title: "Add morning temple visit",
          rationale: "Avoids afternoon crowds",
          targetDayId: "day-1",
          createdAt: "2026-04-01T10:00:00Z",
          verifiedAt: "2026-04-01",
          sources: [{ label: "Official site", url: "https://example.com" }],
          actions: [{ op: "entry.edit", id: "entry-1", fields: { time: "08:00" } }],
        },
      },
    },
    {
      op: "proposal.dismiss",
      description: "Remove a pending proposal card by ID.",
      required: ["id"],
      optional: [],
      example: { op: "proposal.dismiss", id: "prop-1" },
    },
    {
      op: "checklist.add",
      description: "Add a booking, prep, or packing checklist item.",
      required: ["item"],
      optional: [],
      fields: {
        item: "{ id, text, category: 'booking'|'prep'|'packing', done, dueDate?, entryId?, url?, quantity?, note? }",
      },
      example: {
        op: "checklist.add",
        item: {
          id: "chk-1",
          text: "Book JR Pass",
          category: "booking",
          done: false,
          dueDate: "2026-03-15",
        },
      },
    },
    {
      op: "checklist.edit",
      description: "Edit fields on a checklist item.",
      required: ["id", "fields"],
      optional: [],
      fields: {
        text: "string",
        category: "booking | prep | packing",
        done: "boolean",
        dueDate: 'YYYY-MM-DD, or "" to clear',
        entryId: 'entry ID, or "" to clear',
        url: 'URL string, or "" to clear',
        quantity: "positive integer, or null to clear",
        note: 'string, or "" to clear',
      },
      example: {
        op: "checklist.edit",
        id: "chk-1",
        fields: { done: true, note: "Voucher emailed" },
      },
    },
    {
      op: "checklist.delete",
      description: "Delete a checklist item by ID.",
      required: ["id"],
      optional: [],
      example: { op: "checklist.delete", id: "chk-1" },
    },
  ],
};

interface McpPromptArgument {
  name: string;
  description: string;
  required: boolean;
}

interface McpPromptDefinition {
  name: string;
  description: string;
  arguments: McpPromptArgument[];
  buildText: (args: Record<string, string>) => string;
}

const MCP_PROMPTS: readonly McpPromptDefinition[] = [
  {
    name: "plan-new-trip",
    description:
      "Build a grounded new Waybook trip plan from scratch with budget, days, and readiness checks.",
    arguments: [
      {
        name: "destination",
        description: "Primary destination or route (e.g. Kyoto & Osaka).",
        required: true,
      },
      { name: "days", description: "Optional trip length in days.", required: false },
      { name: "startDate", description: "Optional start date (YYYY-MM-DD).", required: false },
      {
        name: "currency",
        description: "Optional ISO 4217 currency code (e.g. USD, JPY).",
        required: false,
      },
    ],
    buildText(args) {
      const lengthPart = args.days ? ` for ${args.days} days` : "";
      const datePart = args.startDate
        ? ` starting ${args.startDate}`
        : " (ask or note if dates are flexible)";
      const currencyPart = args.currency ? ` in ${args.currency}` : "";
      return [
        `Plan a new Waybook trip to ${args.destination}${lengthPart}${datePart}${currencyPart}.`,
        `1. Call waybook_create_trip to create the trip (set currency${args.startDate ? " and startDate" : ""}).`,
        `2. Ground venues with waybook_search_places (limit >= 3) before adding them.`,
        `3. Build the itinerary with waybook_apply_batch using integer minor-unit costs (e.g. 18500 = 185.00), day-by-day pacing, realistic transit legs, and clear Choice Groups for undecided options.`,
        `4. Check waybook_get_gaps and waybook_get_country_guide, then summarize the plan, budget, and any booking deadlines.`,
      ].join("\n");
    },
  },
  {
    name: "audit-and-optimize",
    description:
      "Audit an existing trip for gaps, clashes, routing issues, and readiness items without destructive edits.",
    arguments: [{ name: "tripId", description: "ID of the trip to audit.", required: true }],
    buildText(args) {
      return [
        `Audit and optimize Waybook trip "${args.tripId}" non-destructively:`,
        `1. Read cheaply with waybook_query_summary (avoid waybook_get_trip unless raw fields are needed).`,
        `2. Run waybook_get_gaps and waybook_reality_check to flag missing stays/legs, overlaps, closed days, deadlines, and undecided Choice Groups.`,
        `3. Call waybook_get_readiness and propose missing prep/packing/booking items with waybook_propose_checklist.`,
        `4. For crowded or zigzagging days, inspect waybook_get_day and stage route improvements with waybook_optimize_day_route (stage any waybook_propose_* calls sequentially, threading revision forward).`,
        `5. Do not overwrite the user's trip directly with waybook_apply_batch unless explicitly asked; summarize findings and staged proposals.`,
      ].join("\n");
    },
  },
  {
    name: "hunt-stays-and-flights",
    description:
      "Research and propose competing stay and flight options as reviewable Choice Group cards.",
    arguments: [
      { name: "tripId", description: "ID of the trip to populate options for.", required: true },
      { name: "dayId", description: "Optional target day ID to focus on.", required: false },
    ],
    buildText(args) {
      const target = args.dayId ? ` focusing on day "${args.dayId}"` : "";
      return [
        `Find and propose stay and flight options for Waybook trip "${args.tripId}"${target}:`,
        `1. Read waybook_query_summary (and ${args.dayId ? `waybook_get_day for "${args.dayId}"` : "relevant days via waybook_get_day"}) plus waybook_get_gaps to identify missing stays and legs.`,
        `2. Verify coordinates/neighborhoods with waybook_search_places (limit >= 3).`,
        `3. Propose non-destructive comparison cards using waybook_propose_stay_options and waybook_propose_flight_options with integer minor-unit prices, bookingUrl, and notes (use waybook_propose_batch when attaching verifiedAt/sources provenance).`,
        `4. Remember: each waybook_propose_* call increments trip.revision, so execute them sequentially and thread the returned revision forward.`,
        `5. Summarize trade-offs (price, location, timing, cancellation policy) so the user can pick in the UI.`,
      ].join("\n");
    },
  },
  {
    name: "compare-detour",
    description:
      "Preview, fork, and compare an optional detour city against the current itinerary without disturbing main.",
    arguments: [
      { name: "tripId", description: "ID of the trip to evaluate the detour on.", required: true },
      { name: "city", description: "Detour city or region to evaluate.", required: true },
      { name: "nights", description: "Optional number of nights for the detour.", required: false },
    ],
    buildText(args) {
      const nightsPart = args.nights ? ` (${args.nights} night(s))` : "";
      return [
        `Evaluate adding a detour to ${args.city}${nightsPart} on Waybook trip "${args.tripId}":`,
        `1. Read waybook_query_summary and locate the anchor days where the detour fits.`,
        `2. Call waybook_search_places (limit >= 3) for ${args.city} to get grounded coordinates.`,
        `3. Run waybook_preview_detour and then waybook_preview_route_branch (note: splice keeps fromDayId and rejoinDayId and replaces strictly between them).`,
        `4. If the preview looks viable, call waybook_apply_route_branch (it auto-forks and switches activeBranch), compare with waybook_compare_branches, and call waybook_checkout back to the root node if main should remain active.`,
        `5. Report added distance/days, trade-offs, and branch names.`,
      ].join("\n");
    },
  },
];

const MCP_PROMPT_MAP = new Map<string, McpPromptDefinition>(
  MCP_PROMPTS.map((prompt) => [prompt.name, prompt]),
);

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
  ownerName?: string;
  setIdentity?: WaybookToolApi["setIdentity"];
  fetchImpl?: PhotonFetch;
  sync?: WaybookSyncApi;
  onMutation?: (event: WaybookToolMutation) => void;
}

export interface CreateMcpApiOptions {
  ownerName?: string;
  agentName?: string;
}

interface PersistedMcpIdentity {
  ownerName?: string;
  agentName?: string;
}

interface McpIdentityState {
  clientName?: string;
  explicitAgentName?: string;
}

const identityStateMap = new WeakMap<McpApi, McpIdentityState>();

function readPersistedIdentity(dataDir: string): PersistedMcpIdentity {
  try {
    const raw = readFileSync(path.join(dataDir, IDENTITY_FILE), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) {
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

  identityStateMap.set(api, state);
  return api;
}

function toMcpToolDescriptor(tool: WaybookToolDefinition) {
  const extended = tool as WaybookToolDefinition & {
    openWorldHint?: boolean;
    idempotentHint?: boolean;
  };
  const annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    openWorldHint?: boolean;
    idempotentHint?: boolean;
  } = {
    readOnlyHint: Boolean(tool.readOnlyHint),
    destructiveHint: Boolean(tool.destructiveHint),
  };
  if (typeof extended.openWorldHint === "boolean") {
    annotations.openWorldHint = extended.openWorldHint;
  }
  if (typeof extended.idempotentHint === "boolean") {
    annotations.idempotentHint = extended.idempotentHint;
  }
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations,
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

function errorRecoveryHint(message: string): string {
  const lower = message.toLowerCase();
  const hints: string[] = [];
  if (lower.includes("stale revision")) {
    hints.push(STALE_REVISION_HINT);
  }
  if (lower.includes("missing trip") || lower.includes("unknown trip")) {
    hints.push(UNKNOWN_TRIP_HINT);
  }
  if (UNKNOWN_ENTITY_ERROR_PATTERN.test(lower)) {
    hints.push(UNKNOWN_ENTITY_HINT);
  }
  if (lower.includes("unknown action op") || lower.includes("unknown field")) {
    hints.push(UNKNOWN_BATCH_SCHEMA_HINT);
  }
  return hints.join("");
}

function errorResult(message: string): ToolCallResult {
  const hint = errorRecoveryHint(message);
  const trimmed = message.trimEnd();
  const separator = hint.length > 0 && trimmed.length > 0 && !/[.!?]$/.test(trimmed) ? "." : "";
  return {
    content: [{ type: "text", text: `${message}${separator}${hint}` }],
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

function negotiateProtocolVersion(params: unknown): string {
  const requested =
    isRecord(params) && typeof params.protocolVersion === "string"
      ? params.protocolVersion
      : DEFAULT_PROTOCOL_VERSION;
  return SUPPORTED_PROTOCOL_VERSION_SET.has(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
}

function listResourcesResult() {
  return {
    resources: [
      {
        uri: GUIDE_RESOURCE_URI,
        name: "getting-started",
        title: "Waybook Agent Handbook",
        description:
          "Concise handbook covering Waybook's mental model, Choice Groups, safety ladder, provenance, date/FX/timezone rules, branching, readiness checks, and exports.",
        mimeType: "text/markdown",
      },
      {
        uri: BATCH_SCHEMA_RESOURCE_URI,
        name: "batch-actions",
        title: "Batch Actions Schema & Examples",
        description:
          "Canonical reference and minimal copy-pasteable examples for all supported batch action operations.",
        mimeType: "application/json",
      },
    ],
  };
}

function listResourceTemplatesResult() {
  return {
    resourceTemplates: [
      {
        uriTemplate: TRIP_SUMMARY_TEMPLATE_URI,
        name: "trip-summary",
        title: "Trip Summary",
        description:
          "Live compact summary of a trip (days, budget, readiness, warnings, revision).",
        mimeType: "application/json",
      },
    ],
  };
}

async function handleResourcesRead(
  id: string | number | null,
  params: unknown,
  api: McpApi,
): Promise<JsonRpcResponse> {
  if (!isRecord(params) || typeof params.uri !== "string" || params.uri.trim().length === 0) {
    return rpcError(id, RPC_INVALID_PARAMS, 'Resource read requires a non-empty string "uri"');
  }
  const uri = params.uri.trim();

  if (uri === GUIDE_RESOURCE_URI) {
    return rpcResult(id, {
      contents: [
        {
          uri: GUIDE_RESOURCE_URI,
          mimeType: "text/markdown",
          text: GETTING_STARTED_GUIDE,
        },
      ],
    });
  }

  if (uri === BATCH_SCHEMA_RESOURCE_URI) {
    return rpcResult(id, {
      contents: [
        {
          uri: BATCH_SCHEMA_RESOURCE_URI,
          mimeType: "application/json",
          text: JSON.stringify(BATCH_ACTIONS_SCHEMA, null, 2),
        },
      ],
    });
  }

  if (uri.startsWith(TRIP_SUMMARY_URI_PREFIX) && uri.endsWith(TRIP_SUMMARY_URI_SUFFIX)) {
    const rawTripId = uri.slice(TRIP_SUMMARY_URI_PREFIX.length, -TRIP_SUMMARY_URI_SUFFIX.length);
    let tripId: string;
    try {
      tripId = decodeURIComponent(rawTripId);
    } catch {
      return rpcError(id, RPC_INVALID_PARAMS, `Invalid trip ID encoding in resource URI: ${uri}`);
    }
    if (tripId.length === 0 || tripId.includes("/") || tripId.includes("..")) {
      return rpcError(id, RPC_INVALID_PARAMS, `Invalid trip ID in resource URI: ${uri}`);
    }
    try {
      const summary = await executeWaybookTool(api, "waybook_query_summary", { tripId });
      return rpcResult(id, {
        contents: [
          {
            uri,
            mimeType: "application/json",
            text: JSON.stringify(summary),
          },
        ],
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return rpcError(id, RPC_INVALID_PARAMS, message);
    }
  }

  return rpcError(id, RPC_INVALID_PARAMS, `Unknown resource URI: ${uri}`);
}

function listPromptsResult() {
  return {
    prompts: MCP_PROMPTS.map((prompt) => ({
      name: prompt.name,
      description: prompt.description,
      arguments: prompt.arguments,
    })),
  };
}

function handlePromptsGet(id: string | number | null, params: unknown): JsonRpcResponse {
  if (!isRecord(params) || typeof params.name !== "string" || params.name.trim().length === 0) {
    return rpcError(id, RPC_INVALID_PARAMS, 'Prompt get requires a non-empty string "name"');
  }
  const name = params.name.trim();
  const prompt = MCP_PROMPT_MAP.get(name);
  if (prompt === undefined) {
    return rpcError(id, RPC_INVALID_PARAMS, `Unknown prompt: ${name}`);
  }
  if (params.arguments !== undefined && !isRecord(params.arguments)) {
    return rpcError(id, RPC_INVALID_PARAMS, 'Prompt "arguments" must be an object');
  }
  const rawArgs = isRecord(params.arguments) ? params.arguments : {};
  const resolvedArgs: Record<string, string> = {};
  for (const arg of prompt.arguments) {
    const rawValue = rawArgs[arg.name];
    if (rawValue === undefined || rawValue === null) {
      if (arg.required) {
        return rpcError(
          id,
          RPC_INVALID_PARAMS,
          `Missing required argument "${arg.name}" for prompt "${name}"`,
        );
      }
      continue;
    }
    if (typeof rawValue !== "string") {
      return rpcError(
        id,
        RPC_INVALID_PARAMS,
        `Argument "${arg.name}" for prompt "${name}" must be a string`,
      );
    }
    const trimmed = rawValue.trim();
    if (trimmed.length === 0) {
      if (arg.required) {
        return rpcError(
          id,
          RPC_INVALID_PARAMS,
          `Missing required argument "${arg.name}" for prompt "${name}"`,
        );
      }
      continue;
    }
    resolvedArgs[arg.name] = trimmed;
  }
  return rpcResult(id, {
    description: prompt.description,
    messages: [
      {
        role: "user",
        content: {
          type: "text",
          text: prompt.buildText(resolvedArgs),
        },
      },
    ],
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
    const protocolVersion = negotiateProtocolVersion(params);
    if (
      isRecord(params) &&
      isRecord(params.clientInfo) &&
      typeof params.clientInfo.name === "string"
    ) {
      const clientName = params.clientInfo.name.trim();
      if (clientName !== "") {
        const state = identityStateMap.get(api);
        if (state !== undefined) {
          state.clientName = clientName;
        }
        api.defaultAgentName =
          state?.explicitAgentName ?? formatAgentActorLabel(clientName, api.ownerName);
      }
    }
    return rpcResult(id, {
      protocolVersion,
      capabilities: { tools: {}, resources: {}, prompts: {} },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      instructions: SERVER_INSTRUCTIONS,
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
  if (method === "resources/list") {
    return rpcResult(id, listResourcesResult());
  }
  if (method === "resources/templates/list") {
    return rpcResult(id, listResourceTemplatesResult());
  }
  if (method === "resources/read") {
    return handleResourcesRead(id, params, api);
  }
  if (method === "prompts/list") {
    return rpcResult(id, listPromptsResult());
  }
  if (method === "prompts/get") {
    return handlePromptsGet(id, params);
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
