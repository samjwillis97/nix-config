import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import * as realOs from "node:os";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from "bun:test";
import {
  GOLDEN_APPROVED_PROMPT,
  GOLDEN_APPROVED_REVIEW,
  GOLDEN_CHANGES_REQUESTED_PROMPT,
  GOLDEN_EMPTY_NOTE_CHANGES_REQUESTED_PROMPT,
  GOLDEN_EMPTY_NOTE_REVIEW,
  GOLDEN_INSTRUCTIONS,
  GOLDEN_PAGE_PROMPT,
  GOLDEN_PAGE_REQUEST,
  GOLDEN_REVIEW,
  GOLDEN_THREAD_URL,
  GOLDEN_WIKI_PROMPT,
  GOLDEN_WIKI_REQUEST,
} from "./amp-golden";

const SECRET = "synthetic-webhook-secret-do-not-use";
const AGENT_TOKEN = "synthetic-agent-token-do-not-use";
const API_BASE = "https://supernote-bridge-teeny.williscloud.org";
const CREATED_THREAD_ID = "T-01a24d54-a023-7776-8d4e-455698a7e769";
const RESUMED_THREAD_ID = "T-11111111-1111-1111-1111-111111111111";
const WEBHOOK_KEY = "supernote-bridge";
const WEBHOOK_HEADERS = [
  "x-supernote-bridge-signature",
  "x-supernote-bridge-timestamp",
  "idempotency-key",
];

// Bun memoizes os.homedir(), so each test redirects it to its own temp state
// directory instead of relying on $HOME. The plugin is imported afterwards so
// it binds the redirected homedir.
let home: string | null = null;
const REAL_HOME = realOs.homedir();
mock.module("node:os", () => ({
  ...realOs,
  homedir: () => home ?? REAL_HOME,
}));

const supernote = await import("../supernote-bridge");
const { EventStore, buildRequestPrompt, defaultEventStorePath } = supernote;
const plugin = supernote.default;

interface BridgeItem {
  id: string;
  kind: string;
  status: string;
}

/** Build a signed bridge delivery body for one event type and item. */
function bodyFor(eventID: string, type: string, item: BridgeItem): Buffer {
  return Buffer.from(
    JSON.stringify({
      id: eventID,
      type,
      time: "2026-12-06T12:00:00Z",
      item,
    }),
  );
}

/** Sign a body the way the bridge does: HMAC over "timestamp.body". */
function headersFor(
  body: Uint8Array,
  eventID: string,
  timestamp = Math.floor(Date.now() / 1000),
): Record<string, string> {
  const signature =
    "sha256=" +
    createHmac("sha256", SECRET)
      .update(`${timestamp}.`)
      .update(body)
      .digest("hex");
  return {
    "x-supernote-bridge-timestamp": String(timestamp),
    "x-supernote-bridge-signature": signature,
    "idempotency-key": eventID,
  };
}

interface FakeThread {
  id: string;
  messages: string[];
  appendUserMessage: (message: {
    type: string;
    content: string;
  }) => Promise<void>;
}

interface FakeWebhook {
  key: string;
  headers: string[];
  handler: (event: unknown, ctx: unknown) => Promise<void>;
}

interface FakeAmp {
  api: any;
  threads: Map<string, FakeThread>;
  createdThreadIDs: string[];
  threadLookups: string[];
  agentOptions: Record<string, unknown> | null;
  agentMode: Record<string, unknown> | null;
  webhook: FakeWebhook | null;
  logs: string[];
  dispose: (() => void) | null;
}

/** Build a PluginAPI stand-in that records thread creation, prompts and logs. */
function createFakeAmp(): FakeAmp {
  const createdThreadIDs: string[] = [];
  const fake: FakeAmp = {
    api: null,
    threads: new Map(),
    createdThreadIDs,
    threadLookups: [],
    agentOptions: null,
    agentMode: null,
    webhook: null,
    logs: [],
    dispose: null,
  };

  const handleFor = (id: string): FakeThread => {
    let thread = fake.threads.get(id);
    if (!thread) {
      thread = {
        id,
        messages: [],
        appendUserMessage: async (message) => {
          thread!.messages.push(message.content);
        },
      };
      fake.threads.set(id, thread);
    }
    return thread;
  };

  fake.api = {
    system: { ampURL: new URL("https://ampcode.com") },
    logger: { log: (message: string) => fake.logs.push(message) },
    createAgent: (options: Record<string, unknown>) => {
      fake.agentOptions = options;
      return {
        definition: { name: options.name, instructions: options.instructions },
        createThread: async () => {
          const id = CREATED_THREAD_ID;
          createdThreadIDs.push(id);
          return handleFor(id);
        },
      };
    },
    registerAgentMode: (mode: Record<string, unknown>) => {
      fake.agentMode = mode;
    },
    onDispose: (callback: () => void) => {
      fake.dispose = callback;
    },
    createWebhook: async (config: FakeWebhook) => {
      fake.webhook = config;
      return { url: "https://ampcode.com/webhooks/supernote-bridge" };
    },
    threads: {
      get: (id: string) => {
        fake.threadLookups.push(id);
        return handleFor(id);
      },
    },
  };

  return fake;
}

/** Install a fetch stub for one test and remember how to restore the real one. */
function stubFetch(
  handler: (url: string, init: RequestInit | undefined) => Promise<Response>,
): void {
  const original = globalThis.fetch;
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => handler(String(input), init)) as typeof fetch;
  restoreFetch = () => {
    globalThis.fetch = original;
  };
}

/** Answer the bridge API with a JSON body and record the requested URL. */
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const ORIGINAL_ENV = {
  SUPERNOTE_BRIDGE_AGENT_TOKEN: process.env.SUPERNOTE_BRIDGE_AGENT_TOKEN,
  SUPERNOTE_BRIDGE_WEBHOOK_SECRET: process.env.SUPERNOTE_BRIDGE_WEBHOOK_SECRET,
};

let fake: FakeAmp;
let restoreFetch: (() => void) | null = null;

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "amp-supernote-golden-"));
  process.env.SUPERNOTE_BRIDGE_AGENT_TOKEN = AGENT_TOKEN;
  process.env.SUPERNOTE_BRIDGE_WEBHOOK_SECRET = SECRET;
  fake = createFakeAmp();
  await plugin(fake.api);
});

afterEach(() => {
  fake.dispose?.();
  restoreFetch?.();
  restoreFetch = null;
  if (home) {
    rmSync(home, { recursive: true, force: true });
  }
  home = null;
  if (ORIGINAL_ENV.SUPERNOTE_BRIDGE_AGENT_TOKEN === undefined) {
    delete process.env.SUPERNOTE_BRIDGE_AGENT_TOKEN;
  } else {
    process.env.SUPERNOTE_BRIDGE_AGENT_TOKEN =
      ORIGINAL_ENV.SUPERNOTE_BRIDGE_AGENT_TOKEN;
  }
  if (ORIGINAL_ENV.SUPERNOTE_BRIDGE_WEBHOOK_SECRET === undefined) {
    delete process.env.SUPERNOTE_BRIDGE_WEBHOOK_SECRET;
  } else {
    process.env.SUPERNOTE_BRIDGE_WEBHOOK_SECRET =
      ORIGINAL_ENV.SUPERNOTE_BRIDGE_WEBHOOK_SECRET;
  }
});

afterAll(() => {
  mock.restore();
});

/** Deliver one signed webhook to the handler the plugin registered. */
async function deliver(body: Uint8Array, eventID: string): Promise<void> {
  if (!fake.webhook) {
    throw new Error("the plugin did not register a webhook");
  }
  await fake.webhook.handler(
    { body, headers: headersFor(body, eventID) },
    {
      logger: { log: (message: string) => fake.logs.push(message) },
      signal: new AbortController().signal,
    },
  );
}

function requestEvent(eventID = "evt_0123456789abcdef") {
  return {
    eventID,
    body: bodyFor(eventID, "request.created", {
      id: GOLDEN_PAGE_REQUEST.id,
      kind: "request",
      status: "open",
    }),
  };
}

function reviewEvent(eventID: string, reviewID: string) {
  return {
    eventID,
    body: bodyFor(eventID, "review.decided", {
      id: reviewID,
      kind: "review",
      status: "changes_requested",
    }),
  };
}

const OPEN_PAGE_REQUEST = {
  id: GOLDEN_PAGE_REQUEST.id,
  device_path: "/Notes/planner.note",
  opc_path: "/Notes",
  file_id: "file_0123456789abcdef",
  scope: "page",
  page: 3,
  instruction: "Summarise this page",
  status: "open",
};

describe("Amp prompt golden strings", () => {
  test("page and wiki request prompts match the captured Amp text byte for byte", () => {
    // Build both prompts through the plugin's public helper and compare the
    // whole string with the fixture captured before the core was extracted.
    expect(buildRequestPrompt(GOLDEN_PAGE_REQUEST, GOLDEN_THREAD_URL)).toBe(
      GOLDEN_PAGE_PROMPT,
    );
    expect(buildRequestPrompt(GOLDEN_WIKI_REQUEST, GOLDEN_THREAD_URL)).toBe(
      GOLDEN_WIKI_PROMPT,
    );
  });
});

describe("Amp plugin wiring", () => {
  test("registers the captured agent instructions, agent mode and webhook key", () => {
    // The plugin must hand Amp the same instructions and registration details
    // as before the extraction.
    expect(fake.agentOptions?.instructions).toBe(GOLDEN_INSTRUCTIONS);
    expect(fake.agentOptions?.model).toBe("anthropic/claude-opus-5-5");
    expect(fake.agentOptions?.reasoningEffort).toBe("medium");
    expect(fake.agentMode?.key).toBe("supernote");
    expect(fake.webhook?.key).toBe(WEBHOOK_KEY);
    expect(fake.webhook?.headers).toEqual(WEBHOOK_HEADERS);
  });

  test("starts one orb thread for a new open request and stores its id", async () => {
    // Deliver request.created once; the plugin should create a thread, prompt
    // it with the golden page text and persist the thread id for retries.
    let requestedURL = "";
    let requestedAuth: string | undefined;
    stubFetch(async (url, init) => {
      requestedURL = url;
      requestedAuth = (init?.headers as Record<string, string> | undefined)
        ?.authorization;
      return jsonResponse({ request: OPEN_PAGE_REQUEST });
    });
    const { eventID, body } = requestEvent();

    await deliver(body, eventID);

    expect(requestedURL).toBe(
      `${API_BASE}/api/v1/requests/${GOLDEN_PAGE_REQUEST.id}`,
    );
    expect(requestedAuth).toBe(`Bearer ${AGENT_TOKEN}`);
    expect(fake.createdThreadIDs).toEqual([CREATED_THREAD_ID]);
    expect(fake.threads.get(CREATED_THREAD_ID)?.messages).toEqual([
      GOLDEN_PAGE_PROMPT,
    ]);
    expect(fake.logs).toContain(
      `Started Supernote request thread ${CREATED_THREAD_ID} for ${GOLDEN_PAGE_REQUEST.id}`,
    );

    // The stored thread id is what a later retry resumes from.
    const store = new EventStore(defaultEventStorePath());
    const claim = store.claim(
      {
        id: eventID,
        type: "request.created",
        time: "2026-12-06T12:00:00Z",
        item: {
          id: GOLDEN_PAGE_REQUEST.id,
          kind: "request",
          status: "open",
        },
      },
      Date.now(),
    );
    store.close();
    expect(claim).toEqual({ duplicate: true, threadID: CREATED_THREAD_ID });
  });

  test("resumes the stored thread instead of creating a second one", async () => {
    // Seed a failed claim that already recorded a thread id, then redeliver the
    // event; the plugin must prompt that thread and create nothing.
    const { eventID, body } = requestEvent("evt_resume0123456789abcdef");
    const stored = new EventStore(defaultEventStorePath());
    stored.claim(
      {
        id: eventID,
        type: "request.created",
        time: "2026-12-06T12:00:00Z",
        item: {
          id: GOLDEN_PAGE_REQUEST.id,
          kind: "request",
          status: "open",
        },
      },
      Date.now(),
    );
    stored.setThreadID(eventID, RESUMED_THREAD_ID, Date.now());
    stored.fail(eventID, new Error("crashed"), Date.now());
    stored.close();
    stubFetch(async () => jsonResponse({ request: OPEN_PAGE_REQUEST }));

    await deliver(body, eventID);

    expect(fake.createdThreadIDs).toEqual([]);
    expect(fake.threadLookups).toContain(RESUMED_THREAD_ID);
    expect(fake.threads.get(RESUMED_THREAD_ID)?.messages).toEqual([
      GOLDEN_PAGE_PROMPT.replaceAll(
        GOLDEN_THREAD_URL,
        `https://ampcode.com/threads/${RESUMED_THREAD_ID}`,
      ),
    ]);
    expect(fake.logs).toContain(
      `Resuming Supernote request ${GOLDEN_PAGE_REQUEST.id} in ${RESUMED_THREAD_ID}`,
    );
  });

  test("suppresses a redelivered event without creating another thread", async () => {
    // Deliver the same signed event twice; the second delivery is a duplicate
    // and must not prompt or create anything.
    stubFetch(async () => jsonResponse({ request: OPEN_PAGE_REQUEST }));
    const { eventID, body } = requestEvent();

    await deliver(body, eventID);
    await deliver(body, eventID);

    expect(fake.createdThreadIDs).toEqual([CREATED_THREAD_ID]);
    expect(fake.threads.get(CREATED_THREAD_ID)?.messages).toEqual([
      GOLDEN_PAGE_PROMPT,
    ]);
    expect(fake.logs).toContain(
      `Duplicate Supernote event ${eventID}; already handled`,
    );
  });

  test("forwards a changes_requested decision with the golden prompt", async () => {
    // Deliver review.decided for a thread-origin review; the owning thread must
    // receive the captured changes-requested text.
    const eventID = "evt_review123456789abc";
    const { body } = reviewEvent(eventID, GOLDEN_REVIEW.id);
    stubFetch(async () => jsonResponse({ review: GOLDEN_REVIEW }));

    await deliver(body, eventID);

    expect(fake.threads.get(CREATED_THREAD_ID)?.messages).toEqual([
      GOLDEN_CHANGES_REQUESTED_PROMPT,
    ]);
    expect(fake.logs).toContain(
      `Forwarded Supernote review ${GOLDEN_REVIEW.id} changes_requested to ${CREATED_THREAD_ID}`,
    );
  });

  test("uses the no-note wording when a changes_requested review has no note", async () => {
    // A blank decision note must produce the captured placeholder wording.
    const eventID = "evt_reviewblank1234567";
    const { body } = reviewEvent(eventID, GOLDEN_EMPTY_NOTE_REVIEW.id);
    stubFetch(async () => jsonResponse({ review: GOLDEN_EMPTY_NOTE_REVIEW }));

    await deliver(body, eventID);

    expect(fake.threads.get(CREATED_THREAD_ID)?.messages).toEqual([
      GOLDEN_EMPTY_NOTE_CHANGES_REQUESTED_PROMPT,
    ]);
  });

  test("forwards an approved decision with the golden prompt", async () => {
    // An approved review closes the thread with the captured wrap-up text.
    const eventID = "evt_reviewapproved1234";
    const { body } = reviewEvent(eventID, GOLDEN_APPROVED_REVIEW.id);
    stubFetch(async () => jsonResponse({ review: GOLDEN_APPROVED_REVIEW }));

    await deliver(body, eventID);

    expect(fake.threads.get(CREATED_THREAD_ID)?.messages).toEqual([
      GOLDEN_APPROVED_PROMPT,
    ]);
    expect(fake.logs).toContain(
      `Forwarded Supernote review ${GOLDEN_APPROVED_REVIEW.id} approved to ${CREATED_THREAD_ID}`,
    );
  });

  test("ignores a review whose origin is not an allowed Amp thread", async () => {
    // A request:<id> origin belongs to no thread; nothing may be forwarded.
    const eventID = "evt_reviewforeign1234";
    const review = { ...GOLDEN_REVIEW, origin: "request:req_0123456789abcdef" };
    const { body } = reviewEvent(eventID, review.id);
    stubFetch(async () => jsonResponse({ review }));

    await deliver(body, eventID);

    expect(fake.threads.size).toBe(0);
    expect(fake.logs).toContain(
      `Supernote review ${review.id} has a non-thread origin; nothing to forward`,
    );
  });
});
