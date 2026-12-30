import type { BridgeRequest, BridgeReview } from "./types";

const API_TIMEOUT_MS = 8_000;

/** GET a JSON document from the bridge API with a bounded request time. */
async function bridgeGet<T>(
  apiBase: string,
  path: string,
  token: string,
  signal: AbortSignal,
): Promise<T> {
  const response = await fetch(`${apiBase}${path}`, {
    method: "GET",
    headers: {
      accept: "application/json",
      authorization: `Bearer ${token}`,
    },
    signal: AbortSignal.any([signal, AbortSignal.timeout(API_TIMEOUT_MS)]),
  });
  const text = await response.text();
  if (response.status !== 200) {
    throw new Error(`bridge GET ${path} returned HTTP ${response.status}`);
  }
  return JSON.parse(text) as T;
}

/**
 * Read one request from the bridge and refuse a response that names a
 * different request than the event did.
 */
export async function fetchRequest(
  apiBase: string,
  id: string,
  token: string,
  signal: AbortSignal,
): Promise<BridgeRequest> {
  const path = `/api/v1/requests/${encodeURIComponent(id)}`;
  const response = await bridgeGet<{ request: BridgeRequest }>(
    apiBase,
    path,
    token,
    signal,
  );
  const request = response.request;
  if (!request || request.id !== id) {
    throw new Error("bridge returned a different request than the event named");
  }
  return request;
}

/**
 * Read one review from the bridge and refuse a response that names a
 * different review than the event did.
 */
export async function fetchReview(
  apiBase: string,
  id: string,
  token: string,
  signal: AbortSignal,
): Promise<BridgeReview> {
  const path = `/api/v1/reviews/${encodeURIComponent(id)}`;
  const response = await bridgeGet<{ review: BridgeReview }>(
    apiBase,
    path,
    token,
    signal,
  );
  const review = response.review;
  if (!review || review.id !== id) {
    throw new Error("bridge returned a different review than the event named");
  }
  return review;
}
