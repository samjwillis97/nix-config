import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  DeliveryOutcome,
  EventStore,
  RetryLaterError,
  processDelivery,
  type BridgeEvent,
  type Delivery,
  type EventClaim,
} from "./index";

const SECRET = "synthetic-webhook-secret-do-not-use";
const EVENT_ID = "evt_0123456789abcdef";
const REQUEST_ID = "req_0123456789abcdef";
const REVIEW_ID = "rev_0123456789abcdef";

const REQUEST_EVENT: BridgeEvent = {
  id: EVENT_ID,
  type: "request.created",
  time: "2026-12-06T12:00:00Z",
  item: { id: REQUEST_ID, kind: "request", status: "open" },
};

/** Build a bridge-shaped JSON body for one event type and item. */
function bodyFor(event: BridgeEvent): Buffer {
  return Buffer.from(JSON.stringify(event));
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

let dir: string | null = null;
let store: EventStore;
let logs: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "supernote-core-test-"));
  store = new EventStore(join(dir, "events.sqlite"));
  logs = [];
});

afterEach(() => {
  store.close();
  if (dir) {
    rmSync(dir, { recursive: true, force: true });
  }
  dir = null;
});

/** Assemble one delivery with signed bytes and recording callbacks. */
function deliveryFor(
  event: BridgeEvent,
  overrides: Partial<Delivery> = {},
): Delivery {
  const body = bodyFor(event);
  return {
    body,
    headers: headersFor(body, event.id),
    secret: SECRET,
    store,
    log: (message) => logs.push(message),
    onRequestCreated: async () => {},
    onReviewDecided: async () => {},
    ...overrides,
  };
}

describe("processDelivery outcomes", () => {
  test("handles request.created once, passing the verified event and its claim", async () => {
    // A well-signed request event must reach onRequestCreated with the claim
    // that admitted it, then be marked done so a replay is a duplicate.
    const calls: Array<{ event: BridgeEvent; claim: EventClaim }> = [];
    const outcome = await processDelivery(
      deliveryFor(REQUEST_EVENT, {
        onRequestCreated: async (event, claim) => {
          calls.push({ event, claim });
        },
      }),
    );

    expect(outcome).toBe(DeliveryOutcome.Handled);
    expect(calls).toEqual([
      { event: REQUEST_EVENT, claim: { duplicate: false, threadID: null } },
    ]);
    expect(store.claim(REQUEST_EVENT)).toEqual({
      duplicate: true,
      threadID: null,
    });
  });

  test("dispatches review.decided to the review handler", async () => {
    // A review decision must reach onReviewDecided and never the request path.
    const event: BridgeEvent = {
      id: "evt_review123456789abc",
      type: "review.decided",
      time: "2026-12-06T12:00:00Z",
      item: { id: REVIEW_ID, kind: "review", status: "approved" },
    };
    const requestCalls: BridgeEvent[] = [];
    const reviewCalls: BridgeEvent[] = [];

    const outcome = await processDelivery(
      deliveryFor(event, {
        onRequestCreated: async (seen) => {
          requestCalls.push(seen);
        },
        onReviewDecided: async (seen) => {
          reviewCalls.push(seen);
        },
      }),
    );

    expect(outcome).toBe(DeliveryOutcome.Handled);
    expect(requestCalls).toEqual([]);
    expect(reviewCalls).toEqual([event]);
  });

  test("records an unknown event type without invoking a handler", async () => {
    // Unknown types are recorded for forward compatibility and are not errors.
    const event: BridgeEvent = {
      id: "evt_future123456789abc",
      type: "review.archived",
      time: "2026-12-06T12:00:00Z",
      item: { id: REVIEW_ID, kind: "review", status: "archived" },
    };
    const requestCalls: BridgeEvent[] = [];
    const reviewCalls: BridgeEvent[] = [];

    const outcome = await processDelivery(
      deliveryFor(event, {
        onRequestCreated: async (seen) => {
          requestCalls.push(seen);
        },
        onReviewDecided: async (seen) => {
          reviewCalls.push(seen);
        },
      }),
    );

    expect(outcome).toBe(DeliveryOutcome.Handled);
    expect(requestCalls).toEqual([]);
    expect(reviewCalls).toEqual([]);
    expect(logs).toContain(
      `Recorded Supernote event ${event.id} (review.archived, review ${REVIEW_ID}, archived)`,
    );
  });

  test("returns duplicate for a completed event without calling a handler", async () => {
    // A finished claim must not be acted on again, and the duplicate is logged
    // with the event id.
    store.claim(REQUEST_EVENT);
    store.finish(REQUEST_EVENT.id);
    const calls: BridgeEvent[] = [];

    const outcome = await processDelivery(
      deliveryFor(REQUEST_EVENT, {
        onRequestCreated: async (event) => {
          calls.push(event);
        },
      }),
    );

    expect(outcome).toBe(DeliveryOutcome.Duplicate);
    expect(calls).toEqual([]);
    expect(logs).toContain(
      `Duplicate Supernote event ${EVENT_ID}; already handled`,
    );
  });

  test("rejects a bad signature with a log line and no stored claim", async () => {
    // A whitespace-only change invalidates the HMAC; the delivery is rejected
    // and never claimed, so a corrected retry is not treated as in-flight.
    const delivery = deliveryFor(REQUEST_EVENT);
    const tampered = Buffer.concat([delivery.body, Buffer.from(" ")]);

    const outcome = await processDelivery({ ...delivery, body: tampered });

    expect(outcome).toBe(DeliveryOutcome.Rejected);
    expect(logs).toContain(
      "Rejected Supernote webhook: signature does not match",
    );
    expect(store.claim(REQUEST_EVENT)).toEqual({
      duplicate: false,
      threadID: null,
    });
  });

  test("rethrows RetryLaterError from claim so the sender retries", async () => {
    // A delivery that arrives while the same event is still processing cannot
    // be answered; the claim error must escape unchanged.
    store.claim(REQUEST_EVENT);
    const calls: BridgeEvent[] = [];

    const attempt = processDelivery(
      deliveryFor(REQUEST_EVENT, {
        onRequestCreated: async (event) => {
          calls.push(event);
        },
      }),
    );

    await expect(attempt).rejects.toBeInstanceOf(RetryLaterError);
    expect(calls).toEqual([]);
  });

  test("rethrows a handler failure after recording it as failed", async () => {
    // A handler error marks the event failed (so it is claimable again), logs
    // the event and error, and propagates to the sender.
    const attempt = processDelivery(
      deliveryFor(REQUEST_EVENT, {
        onRequestCreated: async () => {
          throw new Error("bridge is down");
        },
      }),
    );

    await expect(attempt).rejects.toThrow("bridge is down");
    expect(logs).toContain(
      `Supernote event ${EVENT_ID} (request.created) failed: bridge is down`,
    );
    expect(store.claim(REQUEST_EVENT)).toEqual({
      duplicate: false,
      threadID: null,
    });
  });
});
