// Focused unit and integration tests for MCP onboarding, protocol negotiation,
// resources, prompts, tool annotations, and error recovery hints in server/mcp.ts.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import type { Trip } from "../src/types.ts";
import { createMcpApi, handleMcpRequest } from "../server/mcp.ts";

const RPC_INVALID_PARAMS = -32602;

const EXPECTED_BATCH_OPS = [
  "trip.edit",
  "day.add",
  "day.edit",
  "day.move",
  "day.delete",
  "entry.add",
  "entry.edit",
  "entry.move",
  "entry.delete",
  "place.add",
  "place.edit",
  "place.delete",
  "proposal.add",
  "proposal.dismiss",
  "checklist.add",
  "checklist.edit",
  "checklist.delete",
  "attachment.add",
  "attachment.delete",
] as const;

async function withTempApi(
  run: (api: ReturnType<typeof createMcpApi>) => Promise<void>,
): Promise<void> {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "waybook-mcp-onboarding-test-"));
  try {
    await run(createMcpApi(dataDir));
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
}

async function callTool(
  api: ReturnType<typeof createMcpApi>,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; text: string; data: unknown }> {
  const response = await handleMcpRequest(
    {
      jsonrpc: "2.0",
      id: 100,
      method: "tools/call",
      params: { name, arguments: args },
    },
    api,
  );
  assert.ok(response?.result);
  const result = response.result as {
    isError?: boolean;
    content: Array<{ type: string; text: string }>;
  };
  const text = result.content[0].text;
  if (result.isError) {
    return { isError: true, text, data: null };
  }
  return { isError: false, text, data: JSON.parse(text) };
}

test("initialize negotiates supported protocol versions and returns rich instructions", async () => {
  await withTempApi(async (api) => {
    for (const version of ["2025-06-18", "2025-03-26", "2024-11-05"]) {
      const response = await handleMcpRequest(
        {
          jsonrpc: "2.0",
          id: version,
          method: "initialize",
          params: { protocolVersion: version },
        },
        api,
      );
      assert.ok(response?.result);
      const result = response.result as {
        protocolVersion: string;
        capabilities: { tools: object; resources: object; prompts: object };
        instructions: string;
      };
      assert.equal(result.protocolVersion, version);
      assert.deepEqual(result.capabilities, { tools: {}, resources: {}, prompts: {} });
      assert.ok(result.instructions.length > 400);
      assert.ok(
        result.instructions.length < 1800,
        `instructions too long: ${result.instructions.length}`,
      );
    }

    const fallback = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: "old",
        method: "initialize",
        params: { protocolVersion: "1999-01-01" },
      },
      api,
    );
    assert.ok(fallback?.result);
    const fallbackResult = fallback.result as { protocolVersion: string; instructions: string };
    assert.equal(fallbackResult.protocolVersion, "2025-06-18");

    const omitted = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: "omitted",
        method: "initialize",
        params: {},
      },
      api,
    );
    assert.ok(omitted?.result);
    assert.equal((omitted.result as { protocolVersion: string }).protocolVersion, "2025-06-18");

    const text = fallbackResult.instructions;
    for (const required of [
      "waybook_list_trips",
      "waybook_query_summary",
      "waybook_get_trip",
      "waybook_get_day",
      "waybook_propose_*",
      "waybook_optimize_day_route",
      "waybook_apply_batch",
      "trip.revision",
      "18500",
      "waybook_search_places",
      "waybook_locate_places",
      "Transit ·",
      "limit >= 3",
      "waybook_preview_detour",
      "waybook_preview_route_branch",
      "fromDayId",
      "rejoinDayId",
      "waybook_apply_route_branch",
      "waybook_checkout",
      "waybook_compare_branches",
      "waybook_export_ics",
      "waybook_export_gpx",
      "waybook_export_trip",
      "waybook_describe",
      "waybook://guide/getting-started",
    ]) {
      assert.ok(text.includes(required), `instructions missing "${required}"`);
    }
  });
});

test("resources/list, resources/templates/list, and resources/read serve static and live resources", async () => {
  await withTempApi(async (api) => {
    const listed = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "resources/list" }, api);
    assert.ok(listed?.result);
    const resources = (
      listed.result as {
        resources: Array<{ uri: string; mimeType: string; name: string }>;
      }
    ).resources;
    assert.equal(resources.length, 2);
    assert.deepEqual(
      resources.map((r) => ({ uri: r.uri, mimeType: r.mimeType })),
      [
        { uri: "waybook://guide/getting-started", mimeType: "text/markdown" },
        { uri: "waybook://schema/batch-actions", mimeType: "application/json" },
      ],
    );

    const templates = await handleMcpRequest(
      { jsonrpc: "2.0", id: 2, method: "resources/templates/list" },
      api,
    );
    assert.ok(templates?.result);
    const resourceTemplates = (
      templates.result as {
        resourceTemplates: Array<{ uriTemplate: string; mimeType: string }>;
      }
    ).resourceTemplates;
    assert.equal(resourceTemplates.length, 1);
    assert.equal(resourceTemplates[0].uriTemplate, "waybook://trips/{tripId}/summary");
    assert.equal(resourceTemplates[0].mimeType, "application/json");

    // Static guide resource
    const guideRes = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "resources/read",
        params: { uri: "waybook://guide/getting-started" },
      },
      api,
    );
    assert.ok(guideRes?.result);
    const guideContents = (
      guideRes.result as {
        contents: Array<{ uri: string; mimeType: string; text: string }>;
      }
    ).contents;
    assert.equal(guideContents.length, 1);
    assert.equal(guideContents[0].mimeType, "text/markdown");
    assert.match(guideContents[0].text, /Choice Groups/);
    assert.match(guideContents[0].text, /Safety ladder/i);
    assert.match(guideContents[0].text, /verifiedAt/);
    assert.match(guideContents[0].text, /Branching/i);
    for (const term of [
      "waybook_get_expenses",
      "waybook_get_passport",
      "waybook_locate_places",
      "Transit ·",
      "travelers",
      "actualCostMinor",
      "paidBy",
      "splitMode",
      "splitAmong",
      "votes",
    ]) {
      assert.ok(guideContents[0].text.includes(term), `getting-started guide missing "${term}"`);
    }

    // Static batch schema resource covering every supported batch op
    const schemaRes = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "resources/read",
        params: { uri: "waybook://schema/batch-actions" },
      },
      api,
    );
    assert.ok(schemaRes?.result);
    const schemaContents = (
      schemaRes.result as {
        contents: Array<{ uri: string; mimeType: string; text: string }>;
      }
    ).contents;
    assert.equal(schemaContents[0].mimeType, "application/json");
    const parsedSchema = JSON.parse(schemaContents[0].text) as {
      operations: Array<{
        op: string;
        fields?: Record<string, string>;
        example: Record<string, unknown>;
      }>;
    };
    const documentedOps = parsedSchema.operations.map((entry) => entry.op);
    assert.deepEqual(documentedOps, [...EXPECTED_BATCH_OPS]);
    for (const entry of parsedSchema.operations) {
      assert.equal(entry.example.op, entry.op, `example op mismatch for ${entry.op}`);
    }
    const tripEditDoc = parsedSchema.operations.find((entry) => entry.op === "trip.edit");
    assert.ok(tripEditDoc?.fields?.travelers, "trip.edit schema missing travelers field");
    const entryAddDoc = parsedSchema.operations.find((entry) => entry.op === "entry.add");
    const entryEditDoc = parsedSchema.operations.find((entry) => entry.op === "entry.edit");
    for (const field of ["actualCostMinor", "paidBy", "splitMode", "splitAmong", "votes"]) {
      assert.ok(entryAddDoc?.fields?.entry?.includes(field), `entry.add schema missing ${field}`);
      assert.ok(entryEditDoc?.fields?.[field], `entry.edit schema missing ${field}`);
    }

    // Create a trip and verify every documented example passes strict model.ts validation!
    const created = await callTool(api, "waybook_create_trip", {
      title: "Schema Example Check",
      currency: "JPY",
    });
    assert.equal(created.isError, false);
    const trip = (created.data as { trip: Trip }).trip;

    // Seed prerequisite fixtures so each example op can be tested independently with preview_batch.
    const seeded = await callTool(api, "waybook_apply_batch", {
      tripId: trip.id,
      revision: trip.revision,
      actions: [
        { op: "place.add", place: { id: "place-seed", name: "Seed Place" } },
        { op: "day.add", day: { id: "day-1", title: "Day 1" } },
        { op: "day.add", day: { id: "day-2", title: "Day 2" } },
        {
          op: "entry.add",
          entry: { id: "entry-seed", kind: "visit", title: "Seed Entry", dayId: "day-2" },
        },
        {
          op: "entry.add",
          entry: { id: "entry-2", kind: "visit", title: "Entry 2", dayId: "day-2" },
        },
        {
          op: "proposal.add",
          proposal: {
            id: "prop-1",
            authorLabel: "assistant",
            title: "Seed Proposal",
            createdAt: "2026-04-01T10:00:00Z",
            actions: [{ op: "entry.edit", id: "entry-seed", fields: { time: "10:00" } }],
          },
        },
        {
          op: "checklist.add",
          item: { id: "chk-1", text: "Seed item", category: "prep", done: false },
        },
      ],
    });
    assert.equal(seeded.isError, false, `fixture seed failed: ${seeded.text}`);
    const seededRev = (seeded.data as { revision: number }).revision;

    for (const entry of parsedSchema.operations) {
      const actions =
        entry.op === "entry.add" || entry.op === "proposal.add"
          ? [
              { op: "place.add", place: { id: "place-1", name: "Kiyomizu-dera" } },
              ...(entry.op === "proposal.add"
                ? [
                    {
                      op: "entry.add",
                      entry: { id: "entry-1", kind: "visit", title: "Temp", dayId: "day-1" },
                    },
                    {
                      ...entry.example,
                      proposal: {
                        ...(entry.example.proposal as Record<string, unknown>),
                        id: "prop-new",
                      },
                    },
                  ]
                : [entry.example]),
            ]
          : entry.op === "entry.edit" ||
              entry.op === "entry.move" ||
              entry.op === "entry.delete" ||
              entry.op === "attachment.add"
            ? [
                {
                  op: "entry.add",
                  entry: { id: "entry-1", kind: "visit", title: "Temp", dayId: "day-1" },
                },
                entry.example,
              ]
            : entry.op === "attachment.delete"
              ? [
                  {
                    op: "entry.add",
                    entry: { id: "entry-1", kind: "visit", title: "Temp", dayId: "day-1" },
                  },
                  {
                    op: "attachment.add",
                    attachment: {
                      id: "att-1",
                      entryId: "entry-1",
                      name: "boarding-pass.pdf",
                      mimeType: "application/pdf",
                      sizeBytes: 1200,
                      addedAt: "2026-04-01T08:00:00Z",
                    },
                  },
                  entry.example,
                ]
              : entry.op === "place.edit" || entry.op === "place.delete"
                ? [{ op: "place.add", place: { id: "place-1", name: "Temp Place" } }, entry.example]
                : entry.op === "day.add"
                  ? [
                      {
                        ...entry.example,
                        day: { ...(entry.example.day as Record<string, unknown>), id: "day-new" },
                      },
                    ]
                  : entry.op === "checklist.add"
                    ? [
                        {
                          ...entry.example,
                          item: {
                            ...(entry.example.item as Record<string, unknown>),
                            id: "chk-new",
                          },
                        },
                      ]
                    : [entry.example];
      const preview = await callTool(api, "waybook_preview_batch", {
        tripId: trip.id,
        revision: seededRev,
        actions,
      });
      assert.equal(preview.isError, false, `example for ${entry.op} failed: ${preview.text}`);
    }

    // Live trip summary resource matches waybook_query_summary
    const expectedSummary = await callTool(api, "waybook_query_summary", { tripId: trip.id });
    assert.equal(expectedSummary.isError, false);

    const liveRes = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "resources/read",
        params: { uri: `waybook://trips/${encodeURIComponent(trip.id)}/summary` },
      },
      api,
    );
    assert.ok(liveRes?.result);
    const liveContents = (
      liveRes.result as {
        contents: Array<{ uri: string; mimeType: string; text: string }>;
      }
    ).contents;
    assert.equal(liveContents[0].mimeType, "application/json");
    assert.deepEqual(JSON.parse(liveContents[0].text), expectedSummary.data);

    // Invalid params and missing trip return JSON-RPC -32602
    for (const badParams of [
      {},
      { uri: "" },
      { uri: "waybook://unknown/resource" },
      { uri: "waybook://trips/does-not-exist/summary" },
      { uri: "waybook://trips/bad%2Fid/summary" },
      { uri: "waybook://trips/bad%ZZ/summary" },
      { uri: "waybook://trips//summary" },
    ]) {
      const errRes = await handleMcpRequest(
        { jsonrpc: "2.0", id: 6, method: "resources/read", params: badParams },
        api,
      );
      assert.equal(
        errRes?.error?.code,
        RPC_INVALID_PARAMS,
        `expected -32602 for ${JSON.stringify(badParams)}`,
      );
    }
  });
});

test("prompts/list and prompts/get expose the 4 playbooks and validate args", async () => {
  await withTempApi(async (api) => {
    const listed = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "prompts/list" }, api);
    assert.ok(listed?.result);
    const prompts = (
      listed.result as {
        prompts: Array<{
          name: string;
          description: string;
          arguments: Array<{ name: string; required: boolean }>;
        }>;
      }
    ).prompts;
    assert.deepEqual(
      prompts.map((p) => p.name),
      ["plan-new-trip", "audit-and-optimize", "hunt-stays-and-flights", "compare-detour"],
    );

    const plan = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "prompts/get",
        params: {
          name: "plan-new-trip",
          arguments: {
            destination: "Kyoto & Osaka",
            days: "5",
            startDate: "2026-04-01",
            currency: "JPY",
          },
        },
      },
      api,
    );
    const planResult = plan?.result as {
      description: string;
      messages: Array<{ role: string; content: { type: string; text: string } }>;
    };
    assert.equal(planResult.messages[0].role, "user");
    assert.equal(planResult.messages[0].content.type, "text");
    assert.match(planResult.messages[0].content.text, /Kyoto & Osaka/);
    assert.match(planResult.messages[0].content.text, /5 days/);
    assert.match(planResult.messages[0].content.text, /2026-04-01/);
    assert.match(planResult.messages[0].content.text, /JPY/);
    assert.match(planResult.messages[0].content.text, /Transit ·/);
    assert.match(planResult.messages[0].content.text, /waybook_locate_places/);

    const audit = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "prompts/get",
        params: { name: "audit-and-optimize", arguments: { tripId: "trip-123" } },
      },
      api,
    );
    assert.ok(audit?.result);
    assert.match(
      (audit.result as { messages: Array<{ content: { text: string } }> }).messages[0].content.text,
      /trip-123/,
    );

    const hunt = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "prompts/get",
        params: {
          name: "hunt-stays-and-flights",
          arguments: { tripId: "trip-123", dayId: "day-2" },
        },
      },
      api,
    );
    assert.ok(hunt?.result);
    assert.match(
      (hunt.result as { messages: Array<{ content: { text: string } }> }).messages[0].content.text,
      /day-2/,
    );
    assert.match(
      (hunt.result as { messages: Array<{ content: { text: string } }> }).messages[0].content.text,
      /Transit ·/,
    );

    const detour = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "prompts/get",
        params: {
          name: "compare-detour",
          arguments: { tripId: "trip-123", city: "Nara", nights: "1" },
        },
      },
      api,
    );
    assert.ok(detour?.result);
    const detourText = (detour.result as { messages: Array<{ content: { text: string } }> })
      .messages[0].content.text;
    assert.match(detourText, /Nara/);
    assert.match(detourText, /1 night/);
    assert.match(detourText, /splice/);

    // Invalid prompt requests return -32602
    for (const badParams of [
      {},
      { name: "unknown-prompt" },
      { name: "audit-and-optimize" },
      { name: "audit-and-optimize", arguments: { tripId: "   " } },
      { name: "audit-and-optimize", arguments: "not-an-object" },
      { name: "compare-detour", arguments: { tripId: "trip-123" } },
      { name: "plan-new-trip", arguments: { destination: "Rome", days: 4 } },
    ]) {
      const errRes = await handleMcpRequest(
        { jsonrpc: "2.0", id: 6, method: "prompts/get", params: badParams },
        api,
      );
      assert.equal(
        errRes?.error?.code,
        RPC_INVALID_PARAMS,
        `expected -32602 for ${JSON.stringify(badParams)}`,
      );
    }
  });
});

test("tools/list does not collapse consequentialHint into destructiveHint", async () => {
  await withTempApi(async (api) => {
    const listed = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }, api);
    assert.ok(listed?.result);
    const tools = (
      listed.result as {
        tools: Array<{
          name: string;
          annotations: {
            readOnlyHint: boolean;
            destructiveHint: boolean;
            openWorldHint?: boolean;
            idempotentHint?: boolean;
          };
        }>;
      }
    ).tools;
    const byName = new Map(tools.map((tool) => [tool.name, tool]));

    // consequentialHint without destructiveHint stays destructiveHint: false
    for (const name of ["waybook_import_trip", "waybook_join_trip", "waybook_enable_sync"]) {
      const tool = byName.get(name);
      assert.ok(tool, `missing tool ${name}`);
      assert.equal(
        tool.annotations.destructiveHint,
        false,
        `${name} should not be marked destructive`,
      );
      assert.equal(tool.annotations.readOnlyHint, false, `${name} should not be marked read-only`);
    }

    // Explicitly destructive tools remain destructiveHint: true
    for (const name of ["waybook_apply_batch", "waybook_remove_trip"]) {
      assert.equal(byName.get(name)?.annotations.destructiveHint, true);
    }

    // Read-only tools
    for (const name of [
      "waybook_list_trips",
      "waybook_query_summary",
      "waybook_get_expenses",
      "waybook_get_passport",
    ]) {
      assert.equal(byName.get(name)?.annotations.readOnlyHint, true);
      assert.equal(byName.get(name)?.annotations.destructiveHint, false);
    }
    assert.equal(byName.get("waybook_get_expenses")?.annotations.idempotentHint, true);
    assert.equal(byName.get("waybook_get_passport")?.annotations.idempotentHint, true);
  });
});

test("tools/call attaches targeted recovery hints for common agent errors", async () => {
  await withTempApi(async (api) => {
    const created = await callTool(api, "waybook_create_trip", {
      title: "Hints Trip",
      currency: "USD",
    });
    const trip = (created.data as { trip: Trip }).trip;

    // Missing trip
    const missingTrip = await callTool(api, "waybook_query_summary", {
      tripId: "non-existent-trip-id",
    });
    assert.equal(missingTrip.isError, true);
    assert.match(missingTrip.text, /waybook_list_trips/);

    // Stale revision suggests waybook_query_summary, NOT waybook_get_trip
    const stale = await callTool(api, "waybook_apply_batch", {
      tripId: trip.id,
      revision: 99,
      actions: [{ op: "trip.edit", fields: { title: "Stale" } }],
    });
    assert.equal(stale.isError, true);
    assert.match(stale.text, /Stale revision/i);
    assert.match(stale.text, /waybook_query_summary/);
    assert.match(stale.text, /waybook_list_trips/);
    assert.doesNotMatch(stale.text, /waybook_get_trip/);

    // Unknown entry / day / place ID
    const unknownEntry = await callTool(api, "waybook_apply_batch", {
      tripId: trip.id,
      revision: trip.revision,
      actions: [{ op: "entry.edit", id: "missing-entry", fields: { title: "Oops" } }],
    });
    assert.equal(unknownEntry.isError, true);
    assert.match(unknownEntry.text, /waybook_query_summary/);

    const unknownDay = await callTool(api, "waybook_get_day", {
      tripId: trip.id,
      dayId: "missing-day",
    });
    assert.equal(unknownDay.isError, true);
    assert.match(unknownDay.text, /waybook_query_summary/);

    // Unknown batch op
    const unknownOp = await callTool(api, "waybook_apply_batch", {
      tripId: trip.id,
      revision: trip.revision,
      actions: [{ op: "day.teleport", id: "d1" }],
    });
    assert.equal(unknownOp.isError, true);
    assert.match(unknownOp.text, /waybook_describe/);
    assert.match(unknownOp.text, /waybook:\/\/schema\/batch-actions/);

    // Unknown field
    const unknownField = await callTool(api, "waybook_apply_batch", {
      tripId: trip.id,
      revision: trip.revision,
      actions: [{ op: "trip.edit", fields: { bogusField: 123 } }],
    });
    assert.equal(unknownField.isError, true);
    assert.match(unknownField.text, /waybook_describe/);
    assert.match(unknownField.text, /waybook:\/\/schema\/batch-actions/);
  });
});

test("identity composes WAYBOOK_OWNER with clientInfo.name and persists identity.json with 0600", async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "waybook-mcp-identity-test-"));
  const previousOwner = process.env.WAYBOOK_OWNER;
  const previousAgent = process.env.WAYBOOK_AGENT_NAME;
  try {
    delete process.env.WAYBOOK_AGENT_NAME;
    process.env.WAYBOOK_OWNER = "Sam";
    const api = createMcpApi(dataDir);
    await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { clientInfo: { name: "Antigravity" } },
      },
      api,
    );
    assert.equal(api.ownerName, "Sam");
    assert.equal(api.defaultAgentName, "Sam's Antigravity");

    const created = await callTool(api, "waybook_create_trip", { title: "Identity Check" });
    assert.equal(created.isError, false);
    assert.equal((created.data as { authorLabel: string }).authorLabel, "Sam's Antigravity");

    // setIdentity persists to <dataDir>/identity.json with mode 0600.
    assert.ok(api.setIdentity);
    const updated = await api.setIdentity({ ownerName: "Alex", agentName: "Claude Code" });
    assert.equal(updated.actorLabel, "Alex's Claude Code");

    const identityPath = path.join(dataDir, "identity.json");
    const fileMode = (await stat(identityPath)).mode & 0o777;
    assert.equal(fileMode, 0o600);
    const persisted = JSON.parse(await readFile(identityPath, "utf8")) as {
      ownerName?: string;
      agentName?: string;
    };
    assert.deepEqual(persisted, { ownerName: "Alex", agentName: "Claude Code" });

    // Without env/CLI override, persisted identity.json ownerName composes with clientInfo.name.
    delete process.env.WAYBOOK_OWNER;
    const reloaded = createMcpApi(dataDir);
    assert.equal(reloaded.ownerName, "Alex");
    await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: { clientInfo: { name: "Antigravity" } },
      },
      reloaded,
    );
    assert.equal(reloaded.defaultAgentName, "Alex's Antigravity");

    // Env var overrides persisted identity.json ownerName.
    process.env.WAYBOOK_OWNER = "Sam";
    const envOverride = createMcpApi(dataDir);
    assert.equal(envOverride.ownerName, "Sam");

    // Explicit --owner/--agent-name options override env vars.
    process.env.WAYBOOK_AGENT_NAME = "EnvBot";
    const cliOverride = createMcpApi(dataDir, { ownerName: "Taylor", agentName: "CliBot" });
    assert.equal(cliOverride.ownerName, "Taylor");
    assert.equal(cliOverride.defaultAgentName, "CliBot");
    await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 3,
        method: "initialize",
        params: { clientInfo: { name: "Antigravity" } },
      },
      cliOverride,
    );
    assert.equal(cliOverride.defaultAgentName, "CliBot");

    // Getting-started guide documents WAYBOOK_OWNER and ownerName/agentName.
    const guideRes = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 4,
        method: "resources/read",
        params: { uri: "waybook://guide/getting-started" },
      },
      cliOverride,
    );
    assert.ok(guideRes?.result);
    const guideText = (guideRes.result as { contents: Array<{ text: string }> }).contents[0].text;
    assert.match(guideText, /WAYBOOK_OWNER/);
    assert.match(guideText, /ownerName/);
    assert.match(guideText, /Sam's Antigravity/);
  } finally {
    if (previousOwner === undefined) {
      delete process.env.WAYBOOK_OWNER;
    } else {
      process.env.WAYBOOK_OWNER = previousOwner;
    }
    if (previousAgent === undefined) {
      delete process.env.WAYBOOK_AGENT_NAME;
    } else {
      process.env.WAYBOOK_AGENT_NAME = previousAgent;
    }
    await rm(dataDir, { recursive: true, force: true });
  }
});
