import { Database } from "bun:sqlite";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import {
  EventStore,
  RetryLaterError,
  WebhookVerificationError,
  ampThreadIDFromOrigin,
  buildRequestPrompt,
  verifyWebhook,
  type BridgeEvent,
} from "../supernote-bridge";

const SECRET = "synthetic-webhook-secret-do-not-use";
const NOW = 1_800_000_000;

function bodyFor(
  overrides: Record<string, unknown> = {},
  item: Record<string, unknown> = {},
): Buffer {
  return Buffer.from(
    JSON.stringify({
      id: "evt_0123456789abcdef",
      type: "request.created",
      time: "2026-12-06T12:00:00Z",
      item: {
        id: "req_0123456789abcdef",
        kind: "request",
        status: "open",
        ...item,
      },
      ...overrides,
    }),
  );
}

function sign(body: Uint8Array, timestamp: number, secret = SECRET): string {
  return (
    "sha256=" +
    createHmac("sha256", secret)
      .update(`${timestamp}.`)
      .update(body)
      .digest("hex")
  );
}

function headers(
  body: Uint8Array,
  timestamp = NOW,
  id = "evt_0123456789abcdef",
) {
  return {
    "x-supernote-bridge-timestamp": String(timestamp),
    "x-supernote-bridge-signature": sign(body, timestamp),
    "idempotency-key": id,
  };
}

function verify(
  body = bodyFor(),
  headerSet = headers(body),
  now = NOW,
  secret = SECRET,
): BridgeEvent {
  return verifyWebhook(body, headerSet, secret, now);
}

describe("webhook verification", () => {
  test("accepts a correctly signed event and returns only identifiers", () => {
    const body = bodyFor();
    expect(verify(body)).toEqual({
      id: "evt_0123456789abcdef",
      type: "request.created",
      time: "2026-12-06T12:00:00Z",
      item: { id: "req_0123456789abcdef", kind: "request", status: "open" },
    });
  });

  test("rejects a body changed after signing, including whitespace-only changes", () => {
    const body = bodyFor();
    const headerSet = headers(body);
    const changed = Buffer.concat([body, Buffer.from(" ")]);
    expect(() => verify(changed, headerSet)).toThrow(WebhookVerificationError);
  });

  test("rejects the right signature made with a different secret", () => {
    const body = bodyFor();
    const timestamp = NOW;
    const headerSet = {
      "x-supernote-bridge-timestamp": String(timestamp),
      "x-supernote-bridge-signature": sign(body, timestamp, "another-secret"),
      "idempotency-key": "evt_0123456789abcdef",
    };
    expect(() => verify(body, headerSet)).toThrow("signature does not match");
  });

  test("accepts 299 seconds of skew and rejects 301 seconds", () => {
    const body = bodyFor();
    const fresh = NOW - 299;
    expect(verify(body, headers(body, fresh))).toBeTruthy();
    const stale = NOW - 301;
    expect(() => verify(body, headers(body, stale))).toThrow(
      WebhookVerificationError,
    );
    const future = NOW + 301;
    expect(() => verify(body, headers(body, future))).toThrow(
      WebhookVerificationError,
    );
  });

  test("rejects missing headers, a bad idempotency key, and a malformed signature", () => {
    const body = bodyFor();
    const good = headers(body);
    expect(() =>
      verify(body, {
        ...good,
        "x-supernote-bridge-timestamp": undefined,
      } as any),
    ).toThrow(WebhookVerificationError);
    expect(() =>
      verify(body, {
        ...good,
        "x-supernote-bridge-signature": undefined,
      } as any),
    ).toThrow(WebhookVerificationError);
    expect(() =>
      verify(body, { ...good, "idempotency-key": "evt_other" }),
    ).toThrow(WebhookVerificationError);
    expect(() =>
      verify(body, { ...good, "x-supernote-bridge-signature": "sha256=zz" }),
    ).toThrow(WebhookVerificationError);
    expect(() =>
      verify(body, {
        ...good,
        "x-supernote-bridge-signature": sign(body, NOW).toUpperCase(),
      }),
    ).toThrow(WebhookVerificationError);
  });

  test("rejects signed but malformed bodies before any action can use them", () => {
    const cases = [
      { id: "not-an-event" },
      { type: "Request Created" },
      { item: { id: "", kind: "request", status: "open" } },
      { item: { id: "req_1", kind: "../request", status: "open" } },
      { item: { id: "req_1", kind: "request", status: "OPEN" } },
      {
        type: "request.created",
        item: { id: "rev_1", kind: "review", status: "pending" },
      },
      {
        type: "review.decided",
        item: { id: "req_1", kind: "request", status: "open" },
      },
    ];
    for (const overrides of cases) {
      const body = bodyFor(overrides);
      expect(() => verify(body, headers(body))).toThrow(
        WebhookVerificationError,
      );
    }
    const badJSON = Buffer.from('{"id":');
    expect(() =>
      verify(badJSON, {
        "x-supernote-bridge-timestamp": String(NOW),
        "x-supernote-bridge-signature": sign(badJSON, NOW),
        "idempotency-key": "evt_0123456789abcdef",
      }),
    ).toThrow(WebhookVerificationError);
  });

  test("records future unknown event types without treating them as actions", () => {
    const body = bodyFor(
      { id: "evt_futureevent", type: "review.archived" },
      { kind: "review", status: "archived" },
    );
    const headerSet = {
      "x-supernote-bridge-timestamp": String(NOW),
      "x-supernote-bridge-signature": sign(body, NOW),
      "idempotency-key": "evt_futureevent",
    };
    expect(verify(body, headerSet).type).toBe("review.archived");
  });
});

describe("durable dedupe store", () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  function open(): { store: EventStore; path: string } {
    dir = mkdtempSync(join(tmpdir(), "supernote-webhook-test-"));
    const path = join(dir, "events.sqlite");
    return { store: new EventStore(path), path };
  }

  const event: BridgeEvent = {
    id: "evt_0123456789abcdef",
    type: "request.created",
    time: "2026-12-06T12:00:00Z",
    item: { id: "req_0123456789abcdef", kind: "request", status: "open" },
  };

  test("claims once, suppresses a completed replay, and survives reopening", () => {
    const { store, path } = open();
    expect(store.claim(event, NOW)).toEqual({
      duplicate: false,
      threadID: null,
    });
    store.setThreadID(
      event.id,
      "T-11111111-1111-1111-1111-111111111111",
      NOW + 1,
    );
    store.finish(event.id, NOW + 2);
    expect(store.claim(event, NOW + 3)).toEqual({
      duplicate: true,
      threadID: "T-11111111-1111-1111-1111-111111111111",
    });
    store.close();

    const reopened = new EventStore(path);
    expect(reopened.claim(event, NOW + 4).duplicate).toBe(true);
    reopened.close();
  });

  test("rejects a concurrent delivery and re-claims a stale or failed one", () => {
    const { store } = open();
    expect(store.claim(event, NOW).duplicate).toBe(false);
    expect(() => store.claim(event, NOW + 1)).toThrow(RetryLaterError);

    expect(store.claim(event, NOW + 2 * 60 * 1000 + 1).duplicate).toBe(false);
    store.fail(event.id, new Error("temporary"), NOW + 2 * 60 * 1000 + 2);
    expect(store.claim(event, NOW + 2 * 60 * 1000 + 3).duplicate).toBe(false);
    store.close();
  });

  test("tracks event and thread state separately per event id", () => {
    const { store } = open();
    const second = {
      ...event,
      id: "evt_second",
      item: { ...event.item, id: "req_second" },
    };
    store.claim(event, NOW);
    store.setThreadID(event.id, "T-11111111-1111-1111-1111-111111111111", NOW);
    store.finish(event.id, NOW);
    expect(store.claim(second, NOW).duplicate).toBe(false);
    store.close();
  });
});

describe("thread origin parsing and prompts", () => {
  test("accepts only https Amp thread URLs on an allowed host", () => {
    const id = "T-01a24d54-a023-7776-8d4e-455698a7e769";
    expect(
      ampThreadIDFromOrigin(`https://ampcode.com/threads/${id}`, [
        "ampcode.com",
      ]),
    ).toBe(id);
    expect(
      ampThreadIDFromOrigin(`https://ampcode.com/threads/${id}/`, [
        "ampcode.com",
      ]),
    ).toBe(id);
    expect(
      ampThreadIDFromOrigin(`http://ampcode.com/threads/${id}`, [
        "ampcode.com",
      ]),
    ).toBeNull();
    expect(
      ampThreadIDFromOrigin(`https://evil.example/threads/${id}`, [
        "ampcode.com",
      ]),
    ).toBeNull();
    expect(
      ampThreadIDFromOrigin(`https://ampcode.com/threads/not-a-thread`, [
        "ampcode.com",
      ]),
    ).toBeNull();
    expect(ampThreadIDFromOrigin("request:req_1", ["ampcode.com"])).toBeNull();
  });

  test("request prompts contain the verified id and no bridge token", () => {
    const prompt = buildRequestPrompt(
      { id: "req_1", scope: "page" },
      "https://ampcode.com/threads/T-x",
    );
    expect(prompt).toContain("req_1");
    expect(prompt).toContain("home-modules/skills/supernote-agent/SKILL.md");
    expect(prompt).toContain("Read the page or notebook");
    expect(prompt).not.toContain("SUPERNOTE_BRIDGE_AGENT_TOKEN=");
  });

  test("wiki prompts use the wiki skill and do not read a device page", () => {
    const prompt = buildRequestPrompt(
      { id: "req_wiki", scope: "wiki" },
      "https://ampcode.com/threads/T-x",
    );
    expect(prompt).toContain("req_wiki");
    expect(prompt).toContain("home-modules/skills/wiki-steward/SKILL.md");
    expect(prompt).toContain("/claim");
    expect(prompt).toContain("/done");
    expect(prompt).toContain("no device file or page");
    expect(prompt).not.toContain("Read the page or notebook");
    expect(prompt).not.toContain("Upload the result as an EPUB");
    expect(prompt).not.toContain("SUPERNOTE_BRIDGE_AGENT_TOKEN=");
  });
});
