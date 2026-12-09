import { afterEach, describe, expect, test } from "bun:test";
import {
  fetchRequest,
  fetchReview,
  type BridgeRequest,
  type BridgeReview,
} from "./index";

const API_BASE = "https://supernote-bridge-teeny.williscloud.org";
const TOKEN = "synthetic-agent-token-do-not-use";

const REQUEST: BridgeRequest = {
  id: "req_0123456789abcdef",
  device_path: "/Notes/planner.note",
  opc_path: "/Notes",
  file_id: "file_0123456789abcdef",
  scope: "page",
  page: 3,
  instruction: "Summarise this page",
  status: "open",
};

const REVIEW: BridgeReview = {
  id: "rev_0123456789abcdef",
  title: "Q4 planning notes",
  file_path: "/INBOX/Agent/q4-planning.epub",
  file_id: "file_0123456789abcdef",
  version: 2,
  origin: "https://ampcode.com/threads/T-x",
  notes: "reader notes",
  status: "approved",
};

/** Answer every fetch with one status and body while recording the request. */
function stubFetch(
  body: unknown,
  status = 200,
): { urls: string[]; authorizations: Array<string | undefined> } {
  const record = {
    urls: [] as string[],
    authorizations: [] as Array<string | undefined>,
  };
  const original = globalThis.fetch;
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    record.urls.push(String(input));
    record.authorizations.push(
      (init?.headers as Record<string, string> | undefined)?.authorization,
    );
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  restoreFetch = () => {
    globalThis.fetch = original;
  };
  return record;
}

let restoreFetch: (() => void) | null = null;

afterEach(() => {
  restoreFetch?.();
  restoreFetch = null;
});

const SIGNAL = new AbortController().signal;

describe("bridge API reads", () => {
  test("fetchRequest returns the request and authenticates the expected path", async () => {
    // The request fetch must hit the encoded request path with a bearer token
    // and unwrap the bridge's {request} envelope.
    const record = stubFetch({ request: REQUEST });

    const request = await fetchRequest(API_BASE, REQUEST.id, TOKEN, SIGNAL);

    expect(request).toEqual(REQUEST);
    expect(record.urls).toEqual([`${API_BASE}/api/v1/requests/${REQUEST.id}`]);
    expect(record.authorizations).toEqual([`Bearer ${TOKEN}`]);
  });

  test("fetchRequest rejects a non-200 with the path and status", async () => {
    // The sender needs the bridge path and HTTP status in the error so a
    // failure can be diagnosed from the log line.
    stubFetch({ error: "unavailable" }, 503);

    await expect(
      fetchRequest(API_BASE, REQUEST.id, TOKEN, SIGNAL),
    ).rejects.toThrow(
      `bridge GET /api/v1/requests/${REQUEST.id} returned HTTP 503`,
    );
  });

  test("fetchRequest rejects a response for a different request", async () => {
    // A bridge response whose id differs from the event must not be trusted.
    stubFetch({ request: { ...REQUEST, id: "req_other" } });

    await expect(
      fetchRequest(API_BASE, REQUEST.id, TOKEN, SIGNAL),
    ).rejects.toThrow(
      "bridge returned a different request than the event named",
    );
  });

  test("fetchReview returns the review from the review path", async () => {
    // The review fetch must hit the encoded review path and unwrap {review}.
    const record = stubFetch({ review: REVIEW });

    const review = await fetchReview(API_BASE, REVIEW.id, TOKEN, SIGNAL);

    expect(review).toEqual(REVIEW);
    expect(record.urls).toEqual([`${API_BASE}/api/v1/reviews/${REVIEW.id}`]);
    expect(record.authorizations).toEqual([`Bearer ${TOKEN}`]);
  });

  test("fetchReview rejects a non-200 and a response for a different review", async () => {
    // Both review failure modes keep the messages the Amp plugin used.
    stubFetch({ error: "missing" }, 404);
    await expect(
      fetchReview(API_BASE, REVIEW.id, TOKEN, SIGNAL),
    ).rejects.toThrow(
      `bridge GET /api/v1/reviews/${REVIEW.id} returned HTTP 404`,
    );

    restoreFetch?.();
    restoreFetch = null;
    stubFetch({ review: { ...REVIEW, id: "rev_other" } });
    await expect(
      fetchReview(API_BASE, REVIEW.id, TOKEN, SIGNAL),
    ).rejects.toThrow(
      "bridge returned a different review than the event named",
    );
  });
});
