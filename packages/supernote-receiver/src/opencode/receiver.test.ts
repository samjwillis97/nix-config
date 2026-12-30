import { afterEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReceiverConfig } from "./config";
import { startReceiver, type RunningReceiver } from "./server";

const WEBHOOK_SECRET = "synthetic-webhook-secret-do-not-use";
const AGENT_TOKEN = "synthetic-agent-token-do-not-use";
const OPENCODE_PASSWORD = "synthetic-opencode-password-do-not-use";
const SESSION_DIRECTORY = "/home/sam/work";
const REQUEST_ID = "req_0123456789abcdef";
const REVIEW_ID = "rev_0123456789abcdef";
const EVENT_ID = "evt_0123456789abcdef";
const REQUEST_SESSION_ID = "ses_sn_req_0123456789abcdef";
const REQUEST_MESSAGE_ID = "msg_sn_evt_0123456789abcdef";

interface RecordedPrompt {
  sessionID: string;
  body: { id: string; text: string; delivery: string };
}

// The fake bridge serves one request and one review by id and enforces the
// agent bearer token, so receiver bugs surface as failed assertions on calls.
class FakeBridge {
  readonly requests = new Map<string, Record<string, unknown>>();
  readonly reviews = new Map<string, Record<string, unknown>>();
  readonly calls: string[] = [];
  private readonly server;

  constructor() {
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => this.handle(request),
    });
  }

  get url(): string {
    return this.server.url.toString().replace(/\/+$/, "");
  }

  stop(): void {
    this.server.stop(true);
  }

  private handle(request: Request): Response {
    if (request.headers.get("authorization") !== `Bearer ${AGENT_TOKEN}`) {
      return new Response(null, { status: 401 });
    }

    const pathname = new URL(request.url).pathname;
    const requestMatch = /^\/api\/v1\/requests\/([^/]+)$/.exec(pathname);
    if (requestMatch) {
      const id = decodeURIComponent(requestMatch[1]);
      this.calls.push(`request:${id}`);
      const value = this.requests.get(id);
      if (!value) {
        return new Response(null, { status: 404 });
      }
      return Response.json({ request: value });
    }

    const reviewMatch = /^\/api\/v1\/reviews\/([^/]+)$/.exec(pathname);
    if (reviewMatch) {
      const id = decodeURIComponent(reviewMatch[1]);
      this.calls.push(`review:${id}`);
      const value = this.reviews.get(id);
      if (!value) {
        return new Response(null, { status: 404 });
      }
      return Response.json({ review: value });
    }

    return new Response(null, { status: 404 });
  }
}

// The fake OpenCode server mirrors the two API routes the receiver uses,
// records every call, and can fail the next session or prompt request once.
class FakeOpenCode {
  readonly sessionCalls: Array<Record<string, unknown>> = [];
  readonly promptCalls: RecordedPrompt[] = [];
  readonly sessions = new Set<string>();
  readonly calls: string[] = [];
  unauthorized = 0;
  private nextSessionFailure: number | null = null;
  private nextPromptFailure: number | null = null;
  private readonly server;

  constructor() {
    this.server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: (request) => this.handle(request),
    });
  }

  get url(): string {
    return this.server.url.toString().replace(/\/+$/, "");
  }

  registerSession(sessionID: string): void {
    this.sessions.add(sessionID);
  }

  failNextSession(status: number): void {
    this.nextSessionFailure = status;
  }

  failNextPrompt(status: number): void {
    this.nextPromptFailure = status;
  }

  stop(): void {
    this.server.stop(true);
  }

  private async handle(request: Request): Promise<Response> {
    const expected = `Basic ${Buffer.from(`opencode:${OPENCODE_PASSWORD}`).toString("base64")}`;
    if (request.headers.get("authorization") !== expected) {
      this.unauthorized += 1;
      return new Response(null, { status: 401 });
    }
    if (request.method !== "POST") {
      return new Response(null, { status: 404 });
    }

    const pathname = new URL(request.url).pathname;
    if (pathname === "/api/session") {
      const body = (await request.json()) as Record<string, unknown>;
      this.calls.push("session");
      this.sessionCalls.push(body);
      if (this.nextSessionFailure !== null) {
        const status = this.nextSessionFailure;
        this.nextSessionFailure = null;
        return new Response(null, { status });
      }
      this.sessions.add(String(body.id));
      return Response.json({ data: { id: body.id, title: body.title } });
    }

    const promptMatch = /^\/api\/session\/([^/]+)\/prompt$/.exec(pathname);
    if (promptMatch) {
      const sessionID = decodeURIComponent(promptMatch[1]);
      const body = (await request.json()) as RecordedPrompt["body"];
      this.calls.push(`prompt:${sessionID}`);
      this.promptCalls.push({ sessionID, body });
      if (this.nextPromptFailure !== null) {
        const status = this.nextPromptFailure;
        this.nextPromptFailure = null;
        return new Response(null, { status });
      }
      if (!this.sessions.has(sessionID)) {
        return new Response(null, { status: 404 });
      }
      return Response.json({ data: { id: body.id } });
    }

    return new Response(null, { status: 404 });
  }
}

interface TestHarness {
  receiver: RunningReceiver;
  bridge: FakeBridge;
  openCode: FakeOpenCode;
  directory: string;
  logs: string[];
}

const harnesses: TestHarness[] = [];

afterEach(async () => {
  for (const harness of harnesses.splice(0)) {
    await harness.receiver.stop();
    harness.bridge.stop();
    harness.openCode.stop();
    rmSync(harness.directory, { recursive: true, force: true });
  }
});

async function startHarness(
  overrides: Partial<ReceiverConfig> = {},
): Promise<TestHarness> {
  const directory = mkdtempSync(join(tmpdir(), "supernote-receiver-test-"));
  const bridge = new FakeBridge();
  const openCode = new FakeOpenCode();
  const logs: string[] = [];
  const config: ReceiverConfig = {
    listenHost: "127.0.0.1",
    port: 0,
    stateDirectory: join(directory, "state"),
    bridgeApiURL: bridge.url,
    webhookSecret: WEBHOOK_SECRET,
    agentToken: AGENT_TOKEN,
    openCodeURL: openCode.url,
    openCodePassword: OPENCODE_PASSWORD,
    sessionDirectory: SESSION_DIRECTORY,
    model: null,
    ...overrides,
  };
  const receiver = await startReceiver(config, {
    log: (message) => logs.push(message),
  });

  const harness = { receiver, bridge, openCode, directory, logs };
  harnesses.push(harness);
  return harness;
}

function requestFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: REQUEST_ID,
    device_path: "/Note/Page.note",
    opc_path: "/Note/Page.note",
    file_id: "file_0123456789abcdef",
    scope: "page",
    page: 1,
    instruction: "Summarise this page",
    status: "open",
    ...overrides,
  };
}

function reviewFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: REVIEW_ID,
    title: "A review",
    file_path: "/INBOX/Agent/review.epub",
    file_id: "file_fedcba9876543210",
    version: 1,
    origin: "opencode:session:ses_interactive",
    notes: "",
    status: "approved",
    ...overrides,
  };
}

function eventBody(
  overrides: Record<string, unknown> = {},
  item: Record<string, unknown> = {},
): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      id: EVENT_ID,
      type: "request.created",
      time: "2026-12-06T12:00:00Z",
      item: {
        id: REQUEST_ID,
        kind: "request",
        status: "open",
        ...item,
      },
      ...overrides,
    }),
  );
}

function reviewEventBody(overrides: Record<string, unknown> = {}): Uint8Array {
  return eventBody(
    { type: "review.decided", ...overrides },
    { id: REVIEW_ID, kind: "review", status: "decided" },
  );
}

async function deliver(
  harness: TestHarness,
  body: Uint8Array,
  options: { secret?: string; id?: string } = {},
): Promise<Response> {
  const timestamp = Math.floor(Date.now() / 1000);
  const secret = options.secret ?? WEBHOOK_SECRET;
  const id =
    options.id ??
    (JSON.parse(new TextDecoder().decode(body)) as { id: string }).id;
  const signature = createHmac("sha256", secret)
    .update(`${timestamp}.`)
    .update(body)
    .digest("hex");

  return fetch(`${harness.receiver.url}webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-supernote-bridge-timestamp": String(timestamp),
      "x-supernote-bridge-signature": `sha256=${signature}`,
      "idempotency-key": id,
    },
    body,
  });
}

// Tests the receiver's HTTP contract against a signed bridge delivery: a new
// open request must create a deterministic OpenCode session and prompt it.
describe("request.created delivery", () => {
  test("creates the request's session and steers its first prompt", async () => {
    const harness = await startHarness({
      model: { providerID: "claude-agent", id: "opus", variant: "medium" },
    });
    harness.bridge.requests.set(REQUEST_ID, requestFixture());

    const response = await deliver(harness, eventBody());
    expect(response.status).toBe(200);

    expect(harness.bridge.calls).toEqual([`request:${REQUEST_ID}`]);
    expect(harness.openCode.sessionCalls).toHaveLength(1);
    expect(harness.openCode.sessionCalls[0]).toEqual({
      id: REQUEST_SESSION_ID,
      title: `Supernote request ${REQUEST_ID}`,
      location: { directory: SESSION_DIRECTORY },
      model: { providerID: "claude-agent", id: "opus", variant: "medium" },
    });

    expect(harness.openCode.promptCalls).toHaveLength(1);
    const prompt = harness.openCode.promptCalls[0];
    expect(prompt.sessionID).toBe(REQUEST_SESSION_ID);
    expect(prompt.body.id).toBe(REQUEST_MESSAGE_ID);
    expect(prompt.body.delivery).toBe("steer");
    expect(prompt.body.text).toContain(REQUEST_ID);
    expect(prompt.body.text).toContain(
      `opencode:session:${REQUEST_SESSION_ID}`,
    );
    expect(prompt.body.text).not.toContain(AGENT_TOKEN);
    expect(prompt.body.text).not.toContain(OPENCODE_PASSWORD);
    expect(harness.openCode.unauthorized).toBe(0);

    const logs = harness.logs.join("\n");
    expect(logs).not.toContain(AGENT_TOKEN);
    expect(logs).not.toContain(OPENCODE_PASSWORD);
    expect(logs).not.toContain(WEBHOOK_SECRET);
  });

  test("omits the model when none is configured", async () => {
    const harness = await startHarness();
    harness.bridge.requests.set(REQUEST_ID, requestFixture());

    const response = await deliver(harness, eventBody());
    expect(response.status).toBe(200);
    expect(harness.openCode.sessionCalls[0]).not.toHaveProperty("model");
  });

  test("does nothing when the request is no longer open", async () => {
    const harness = await startHarness();
    harness.bridge.requests.set(
      REQUEST_ID,
      requestFixture({ status: "claimed" }),
    );

    const response = await deliver(harness, eventBody());
    expect(response.status).toBe(200);
    expect(harness.openCode.calls).toEqual([]);
  });

  test("records an unknown event type without calling either service", async () => {
    const harness = await startHarness();
    const body = eventBody(
      { id: "evt_futureevent", type: "review.archived" },
      { id: REVIEW_ID, kind: "review", status: "archived" },
    );

    const response = await deliver(harness, body, { id: "evt_futureevent" });
    expect(response.status).toBe(200);
    expect(harness.bridge.calls).toEqual([]);
    expect(harness.openCode.calls).toEqual([]);
  });
});

// Tests dedupe: a replayed event is acknowledged but performs no bridge or
// OpenCode work the second time.
describe("duplicate delivery", () => {
  test("acknowledges a replayed event without repeating its calls", async () => {
    const harness = await startHarness();
    harness.bridge.requests.set(REQUEST_ID, requestFixture());
    const body = eventBody();

    expect((await deliver(harness, body)).status).toBe(200);
    expect((await deliver(harness, body)).status).toBe(200);

    expect(harness.bridge.calls).toEqual([`request:${REQUEST_ID}`]);
    expect(harness.openCode.sessionCalls).toHaveLength(1);
    expect(harness.openCode.promptCalls).toHaveLength(1);
  });
});

// Tests rejection: an unsigned or wrongly signed delivery is acknowledged with
// 200 so the bridge does not retry it, and neither service is called.
describe("rejected delivery", () => {
  test("returns 200 for a bad signature and makes no calls", async () => {
    const harness = await startHarness();

    const response = await deliver(harness, eventBody(), {
      secret: "a-different-secret",
    });
    expect(response.status).toBe(200);
    expect(harness.bridge.calls).toEqual([]);
    expect(harness.openCode.calls).toEqual([]);
  });

  test("returns 200 for missing signature headers and makes no calls", async () => {
    const harness = await startHarness();

    const response = await fetch(`${harness.receiver.url}webhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: eventBody(),
    });
    expect(response.status).toBe(200);
    expect(harness.bridge.calls).toEqual([]);
    expect(harness.openCode.calls).toEqual([]);
  });
});

// Tests retryability: an OpenCode failure returns 503, and the bridge's retry
// reuses the same session and message ids instead of starting a second session.
describe("retry after an OpenCode failure", () => {
  test("returns 503 when the prompt's session or location is missing", async () => {
    // OpenCode answers 404 both for a missing session and for a session
    // directory it cannot open. A request must not be marked done in that
    // case, or the bridge would never retry and the request is lost.
    const harness = await startHarness();
    harness.bridge.requests.set(REQUEST_ID, requestFixture());
    harness.openCode.failNextPrompt(404);
    const body = eventBody();

    const first = await deliver(harness, body);
    expect(first.status).toBe(503);
    expect(harness.openCode.promptCalls).toHaveLength(1);

    const second = await deliver(harness, body);
    expect(second.status).toBe(200);
    expect(harness.openCode.sessionCalls).toHaveLength(2);
    expect(harness.openCode.promptCalls).toHaveLength(2);
    expect(harness.openCode.sessionCalls[1].id).toBe(
      harness.openCode.sessionCalls[0].id,
    );
    expect(harness.openCode.promptCalls[1].body.id).toBe(
      harness.openCode.promptCalls[0].body.id,
    );
  });

  test("returns 503 when session creation fails and retries the same session id", async () => {
    const harness = await startHarness();
    harness.bridge.requests.set(REQUEST_ID, requestFixture());
    harness.openCode.failNextSession(500);
    const body = eventBody();

    const first = await deliver(harness, body);
    expect(first.status).toBe(503);
    expect(harness.openCode.promptCalls).toEqual([]);

    const second = await deliver(harness, body);
    expect(second.status).toBe(200);
    expect(harness.openCode.sessionCalls).toHaveLength(2);
    expect(harness.openCode.sessionCalls[1].id).toBe(
      harness.openCode.sessionCalls[0].id,
    );
    expect(harness.openCode.promptCalls).toHaveLength(1);
  });

  test("returns 503 then succeeds with identical ids", async () => {
    const harness = await startHarness();
    harness.bridge.requests.set(REQUEST_ID, requestFixture());
    harness.openCode.failNextPrompt(502);
    const body = eventBody();

    const first = await deliver(harness, body);
    expect(first.status).toBe(503);
    expect(harness.openCode.sessionCalls).toHaveLength(1);
    expect(harness.openCode.promptCalls).toHaveLength(1);

    const second = await deliver(harness, body);
    expect(second.status).toBe(200);
    expect(harness.openCode.sessionCalls).toHaveLength(2);
    expect(harness.openCode.sessionCalls[1]).toEqual(
      harness.openCode.sessionCalls[0],
    );
    expect(harness.openCode.promptCalls).toHaveLength(2);
    expect(harness.openCode.promptCalls[1].sessionID).toBe(
      harness.openCode.promptCalls[0].sessionID,
    );
    expect(harness.openCode.promptCalls[1].body.id).toBe(
      harness.openCode.promptCalls[0].body.id,
    );
    expect(harness.openCode.promptCalls[1].body.text).toBe(
      harness.openCode.promptCalls[0].body.text,
    );
  });
});

// Tests review forwarding: a decision for a session this receiver owns is
// queued into that session, while foreign origins are acknowledged and ignored.
describe("review.decided delivery", () => {
  test("queues an approved decision into the owning session", async () => {
    const harness = await startHarness();
    harness.openCode.registerSession("ses_interactive");
    harness.bridge.reviews.set(REVIEW_ID, reviewFixture());

    const response = await deliver(harness, reviewEventBody());
    expect(response.status).toBe(200);

    expect(harness.bridge.calls).toEqual([`review:${REVIEW_ID}`]);
    expect(harness.openCode.sessionCalls).toEqual([]);
    expect(harness.openCode.promptCalls).toHaveLength(1);
    const prompt = harness.openCode.promptCalls[0];
    expect(prompt.sessionID).toBe("ses_interactive");
    expect(prompt.body.id).toBe(REQUEST_MESSAGE_ID);
    expect(prompt.body.delivery).toBe("queue");
    expect(prompt.body.text).toContain(REVIEW_ID);
    expect(prompt.body.text).not.toContain(AGENT_TOKEN);
  });

  test("includes a changes-requested note and the session identity", async () => {
    const harness = await startHarness();
    harness.openCode.registerSession("ses_interactive");
    harness.bridge.reviews.set(
      REVIEW_ID,
      reviewFixture({
        status: "changes_requested",
        decision_note: "Tighten the conclusion",
      }),
    );

    const response = await deliver(harness, reviewEventBody());
    expect(response.status).toBe(200);
    const text = harness.openCode.promptCalls[0].body.text;
    expect(text).toContain("Tighten the conclusion");
    expect(text).toContain("opencode:session:ses_interactive");
  });

  test("ignores Amp and request origins without prompting", async () => {
    const origins = [
      "https://ampcode.com/threads/T-01a24d54-a023-7776-8d4e-455698a7e769",
      `request:${REQUEST_ID}`,
    ];
    for (const [index, origin] of origins.entries()) {
      const harness = await startHarness();
      const eventID = `evt_foreign${index}`;
      harness.bridge.reviews.set(
        REVIEW_ID,
        reviewFixture({ origin, status: "approved" }),
      );

      const response = await deliver(
        harness,
        reviewEventBody({ id: eventID }),
        { id: eventID },
      );
      expect(response.status).toBe(200);
      expect(harness.openCode.calls).toEqual([]);
    }
  });

  test("treats a decision for a missing session as handled", async () => {
    const harness = await startHarness();
    harness.bridge.reviews.set(
      REVIEW_ID,
      reviewFixture({
        origin: "opencode:session:ses_closed",
        status: "approved",
      }),
    );

    const response = await deliver(harness, reviewEventBody());
    expect(response.status).toBe(200);
    expect(harness.openCode.sessionCalls).toEqual([]);
    expect(harness.openCode.promptCalls).toHaveLength(1);
    expect(harness.openCode.promptCalls[0].sessionID).toBe("ses_closed");
  });

  test("ignores a review that is not yet decided", async () => {
    const harness = await startHarness();
    harness.openCode.registerSession("ses_interactive");
    harness.bridge.reviews.set(REVIEW_ID, reviewFixture({ status: "pending" }));

    const response = await deliver(harness, reviewEventBody());
    expect(response.status).toBe(200);
    expect(harness.openCode.calls).toEqual([]);
  });
});

// Tests the HTTP surface: health, unknown routes, method mismatches, and the
// one MiB delivery limit.
describe("HTTP routes and limits", () => {
  test("serves health, rejects unknown routes, and rejects non-POST webhooks", async () => {
    const harness = await startHarness();

    const health = await fetch(`${harness.receiver.url}healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok" });

    const unknown = await fetch(`${harness.receiver.url}nope`);
    expect(unknown.status).toBe(404);

    const wrongMethod = await fetch(`${harness.receiver.url}webhook`);
    expect(wrongMethod.status).toBe(404);
  });

  test("rejects a body larger than one MiB with 413", async () => {
    const harness = await startHarness();

    const response = await fetch(`${harness.receiver.url}webhook`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: new Uint8Array(1024 * 1024 + 1),
    });
    expect(response.status).toBe(413);
    expect(harness.bridge.calls).toEqual([]);
  });
});
