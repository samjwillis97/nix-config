// @amp-agent-mode {"key":"supernote","label":"Supernote"}
import type {
  Agent,
  PluginAPI,
  PluginThread,
  WebhookEvent,
  WebhookHandlerContext,
} from "@ampcode/plugin";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  EventStore,
  Harness,
  buildInstructions,
  buildRequestPrompt as buildCoreRequestPrompt,
  buildReviewDecisionPrompt as buildCoreReviewDecisionPrompt,
  errorMessage,
  fetchRequest,
  fetchReview,
  processDelivery,
  type BridgeEvent,
  type BridgeRequest,
  type BridgeReview,
  type EventClaim,
} from "../../packages/supernote-receiver/src/core/index.ts";

export {
  EventStore,
  RetryLaterError,
  WebhookVerificationError,
  verifyWebhook,
} from "../../packages/supernote-receiver/src/core/index.ts";
export type {
  BridgeEvent,
  BridgeRequest,
  BridgeReview,
  EventClaim,
} from "../../packages/supernote-receiver/src/core/index.ts";

export const description =
  "Receives signed Supernote bridge webhooks, starts an agent for new requests, and forwards review decisions to the owning Amp thread.";

const WEBHOOK_KEY = "supernote-bridge";
const API_BASE = "https://supernote-bridge-teeny.williscloud.org";
const WEBHOOK_HEADERS = [
  "x-supernote-bridge-signature",
  "x-supernote-bridge-timestamp",
  "idempotency-key",
] as const;
const AGENT_MODE_KEY = "supernote";
const AGENT_MODEL = "anthropic/claude-opus-5-5";
const AGENT_EFFORT = "medium" as const;
const THREAD_ID_PATTERN = /^T-[A-Za-z0-9-]{1,80}$/;

const AGENT_INSTRUCTIONS = buildInstructions(Harness.Amp, API_BASE);

export function defaultEventStorePath(): string {
  return join(
    homedir(),
    ".local",
    "state",
    "amp-supernote-bridge",
    "webhook-events.sqlite",
  );
}

function stateDirectory(): string {
  const directory = join(homedir(), ".local", "state", "amp-supernote-bridge");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  return directory;
}

function writeWebhookURL(url: string): void {
  const path = join(stateDirectory(), "webhook-url");
  writeFileSync(path, url, { mode: 0o600 });
  chmodSync(path, 0o600);
}

function requireSecret(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not configured in this orb`);
  return value;
}

export function ampThreadIDFromOrigin(
  origin: string,
  allowedHosts: readonly string[],
): string | null {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (!allowedHosts.includes(parsed.host)) return null;
  const match = /^\/threads\/(T-[A-Za-z0-9-]+)\/?$/.exec(parsed.pathname);
  if (!match || !THREAD_ID_PATTERN.test(match[1])) return null;
  return match[1];
}

function threadURL(amp: PluginAPI, thread: PluginThread): string {
  return new URL(`/threads/${thread.id}`, amp.system.ampURL).toString();
}

export function buildRequestPrompt(
  request: Pick<BridgeRequest, "id" | "scope">,
  threadUrl: string,
): string {
  return buildCoreRequestPrompt(Harness.Amp, API_BASE, request, threadUrl);
}

function buildReviewDecisionPrompt(
  review: BridgeReview,
  threadUrl: string,
): string | null {
  return buildCoreReviewDecisionPrompt(Harness.Amp, review, threadUrl);
}

async function handleRequestCreated(
  amp: PluginAPI,
  store: EventStore,
  agent: Agent,
  event: BridgeEvent,
  claim: EventClaim,
  ctx: WebhookHandlerContext,
): Promise<void> {
  const token = requireSecret("SUPERNOTE_BRIDGE_AGENT_TOKEN");
  const request = await fetchRequest(
    API_BASE,
    event.item.id,
    token,
    ctx.signal,
  );
  if (request.status !== "open") {
    ctx.logger.log(
      `Supernote request ${request.id} is ${request.status}; no thread started`,
    );
    return;
  }

  let thread: PluginThread | null = null;
  if (claim.threadID) {
    ctx.logger.log(
      `Resuming Supernote request ${request.id} in ${claim.threadID}`,
    );
    thread = amp.threads.get(claim.threadID as PluginThread["id"]);
  } else {
    thread = await agent.createThread({ executor: "orb" });
    store.setThreadID(event.id, thread.id);
    ctx.logger.log(
      `Started Supernote request thread ${thread.id} for ${request.id}`,
    );
  }
  const threadUrl = threadURL(amp, thread);
  await thread.appendUserMessage({
    type: "user-message",
    content: buildRequestPrompt(request, threadUrl),
  });
}

async function handleReviewDecided(
  amp: PluginAPI,
  event: BridgeEvent,
  ctx: WebhookHandlerContext,
): Promise<void> {
  const token = requireSecret("SUPERNOTE_BRIDGE_AGENT_TOKEN");
  const review = await fetchReview(API_BASE, event.item.id, token, ctx.signal);
  if (review.status !== "approved" && review.status !== "changes_requested") {
    ctx.logger.log(
      `Supernote review ${review.id} is ${review.status}; nothing to forward`,
    );
    return;
  }

  const allowedHosts = ["ampcode.com", amp.system.ampURL.host];
  const threadID = ampThreadIDFromOrigin(review.origin, allowedHosts);
  if (!threadID) {
    ctx.logger.log(
      `Supernote review ${review.id} has a non-thread origin; nothing to forward`,
    );
    return;
  }
  const thread = amp.threads.get(threadID as PluginThread["id"]);
  const message = buildReviewDecisionPrompt(review, threadURL(amp, thread));
  if (!message) {
    ctx.logger.log(
      `Supernote review ${review.id} is ${review.status}; nothing to forward`,
    );
    return;
  }
  await thread.appendUserMessage({ type: "user-message", content: message });
  ctx.logger.log(
    `Forwarded Supernote review ${review.id} ${review.status} to ${threadID}`,
  );
}

export default async function (amp: PluginAPI) {
  const store = new EventStore(defaultEventStorePath());
  const agent = amp.createAgent({
    name: "Supernote Agent",
    model: AGENT_MODEL,
    reasoningEffort: AGENT_EFFORT,
    instructions: AGENT_INSTRUCTIONS,
    display: { label: "Supernote" },
  });
  amp.registerAgentMode({
    key: AGENT_MODE_KEY,
    label: "Supernote",
    description: "Handles Supernote bridge requests and review revisions.",
    agent: agent.definition,
  });

  amp.onDispose(() => {
    store.close();
  });

  try {
    const registration = await amp.createWebhook({
      key: WEBHOOK_KEY,
      headers: [...WEBHOOK_HEADERS],
      handler: async (event: WebhookEvent, ctx: WebhookHandlerContext) => {
        const secret = requireSecret("SUPERNOTE_BRIDGE_WEBHOOK_SECRET");
        await processDelivery({
          body: event.body,
          headers: event.headers,
          secret,
          store,
          log: (message) => ctx.logger.log(message),
          onRequestCreated: (verified, claim) =>
            handleRequestCreated(amp, store, agent, verified, claim, ctx),
          onReviewDecided: (verified) =>
            handleReviewDecided(amp, verified, ctx),
        });
      },
    });
    writeWebhookURL(registration.url);
    amp.logger.log(
      `Supernote bridge webhook registered under key ${WEBHOOK_KEY}`,
    );
  } catch (error) {
    // createWebhook is unavailable outside an Orb (for example in a local CLI
    // session); the rest of the plugin can still load there.
    amp.logger.log(
      `Supernote bridge webhook registration failed: ${errorMessage(error)}`,
    );
  }
}
