import { createHmac, timingSafeEqual } from "node:crypto";
import { WebhookVerificationError } from "./errors";
import type { BridgeEvent } from "./types";

const MAX_CLOCK_SKEW_SECONDS = 5 * 60;

const EVENT_ID_PATTERN = /^evt_[A-Za-z0-9_-]{1,64}$/;
const ITEM_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const EVENT_TYPE_PATTERN = /^[a-z][a-z0-9_.-]{0,63}$/;
const STATUS_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Verify a bridge delivery and return the small event after checking its
 * shape. The caller must pass the exact request bytes and the raw header
 * values; the body is never trusted beyond these identifiers.
 */
export function verifyWebhook(
  body: Uint8Array,
  headers: Readonly<Record<string, string | undefined>>,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): BridgeEvent {
  if (!secret) throw new WebhookVerificationError("webhook secret is empty");

  const rawTimestamp = headers["x-supernote-bridge-timestamp"]?.trim() ?? "";
  if (!/^\d{1,12}$/.test(rawTimestamp)) {
    throw new WebhookVerificationError("missing or invalid timestamp header");
  }
  const timestamp = Number(rawTimestamp);
  if (Math.abs(nowSeconds - timestamp) > MAX_CLOCK_SKEW_SECONDS) {
    throw new WebhookVerificationError(
      "timestamp is outside the allowed clock skew",
    );
  }

  const signatureHeader = headers["x-supernote-bridge-signature"]?.trim() ?? "";
  if (!signatureHeader.startsWith("sha256=")) {
    throw new WebhookVerificationError("missing or invalid signature header");
  }
  const providedHex = signatureHeader.slice("sha256=".length);
  if (!/^[0-9a-fA-F]{64}$/.test(providedHex)) {
    throw new WebhookVerificationError("missing or invalid signature header");
  }

  const expected = createHmac("sha256", secret)
    .update(`${rawTimestamp}.`)
    .update(body)
    .digest();
  const provided = Buffer.from(providedHex, "hex");
  if (
    provided.length !== expected.length ||
    !timingSafeEqual(provided, expected)
  ) {
    throw new WebhookVerificationError("signature does not match");
  }

  let decoded: unknown;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(body);
    decoded = JSON.parse(text);
  } catch {
    throw new WebhookVerificationError("body is not valid UTF-8 JSON");
  }
  if (!isRecord(decoded))
    throw new WebhookVerificationError("body is not a JSON object");

  const id = decoded.id;
  const type = decoded.type;
  const time = decoded.time;
  const item = decoded.item;
  if (typeof id !== "string" || !EVENT_ID_PATTERN.test(id)) {
    throw new WebhookVerificationError("body has an invalid event id");
  }
  if (typeof type !== "string" || !EVENT_TYPE_PATTERN.test(type)) {
    throw new WebhookVerificationError("body has an invalid event type");
  }
  if (typeof time !== "string" || time.length > 64) {
    throw new WebhookVerificationError("body has an invalid event time");
  }
  if (!isRecord(item)) throw new WebhookVerificationError("body has no item");

  const itemID = item.id;
  const itemKind = item.kind;
  const itemStatus = item.status;
  if (typeof itemID !== "string" || !ITEM_ID_PATTERN.test(itemID)) {
    throw new WebhookVerificationError("body has an invalid item id");
  }
  if (typeof itemKind !== "string" || !STATUS_PATTERN.test(itemKind)) {
    throw new WebhookVerificationError("body has an invalid item kind");
  }
  if (typeof itemStatus !== "string" || !STATUS_PATTERN.test(itemStatus)) {
    throw new WebhookVerificationError("body has an invalid item status");
  }
  if (type === "request.created" && itemKind !== "request") {
    throw new WebhookVerificationError(
      "request.created did not carry a request item",
    );
  }
  if (type === "review.decided" && itemKind !== "review") {
    throw new WebhookVerificationError(
      "review.decided did not carry a review item",
    );
  }

  const idempotencyKey = headers["idempotency-key"]?.trim() ?? "";
  if (!EVENT_ID_PATTERN.test(idempotencyKey) || idempotencyKey !== id) {
    throw new WebhookVerificationError(
      "idempotency key does not match the event id",
    );
  }

  return {
    id,
    type,
    time,
    item: { id: itemID, kind: itemKind, status: itemStatus },
  };
}
