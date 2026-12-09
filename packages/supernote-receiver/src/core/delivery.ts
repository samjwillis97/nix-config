import { WebhookVerificationError, errorMessage } from "./errors";
import type { EventClaim, EventStore } from "./store";
import { DeliveryOutcome, type BridgeEvent } from "./types";
import { verifyWebhook } from "./webhook";

/** Event types that trigger work; every other type is only recorded. */
const REQUEST_CREATED_EVENT = "request.created";
const REVIEW_DECIDED_EVENT = "review.decided";

/**
 * Everything one webhook delivery needs. The harness adapter owns the parts
 * that differ per receiver: where state lives and what a request or review
 * means to it.
 */
export interface Delivery {
  body: Uint8Array;
  headers: Readonly<Record<string, string | undefined>>;
  secret: string;
  store: EventStore;
  log: (message: string) => void;
  onRequestCreated: (event: BridgeEvent, claim: EventClaim) => Promise<void>;
  onReviewDecided: (event: BridgeEvent) => Promise<void>;
}

/**
 * Verify, claim, dispatch and settle one delivery. A bad delivery is rejected
 * without touching the store. Claim contention escapes as RetryLaterError so
 * the sender retries; a handler failure is recorded before it is rethrown.
 */
export async function processDelivery(
  delivery: Delivery,
): Promise<DeliveryOutcome> {
  let event: BridgeEvent;
  try {
    event = verifyWebhook(delivery.body, delivery.headers, delivery.secret);
  } catch (error) {
    if (error instanceof WebhookVerificationError) {
      // A bad or malformed delivery is not retryable: an attacker or a
      // broken sender would otherwise consume delivery capacity for an hour.
      delivery.log(`Rejected Supernote webhook: ${errorMessage(error)}`);
      return DeliveryOutcome.Rejected;
    }
    throw error;
  }

  const claim = delivery.store.claim(event);
  if (claim.duplicate) {
    delivery.log(`Duplicate Supernote event ${event.id}; already handled`);
    return DeliveryOutcome.Duplicate;
  }

  try {
    await dispatch(delivery, event, claim);
    delivery.store.finish(event.id);
    return DeliveryOutcome.Handled;
  } catch (error) {
    delivery.store.fail(event.id, error);
    delivery.log(
      `Supernote event ${event.id} (${event.type}) failed: ${errorMessage(error)}`,
    );
    throw error;
  }
}

/** Send a claimed event to the handler for its type, or record it. */
async function dispatch(
  delivery: Delivery,
  event: BridgeEvent,
  claim: EventClaim,
): Promise<void> {
  switch (event.type) {
    case REQUEST_CREATED_EVENT:
      await delivery.onRequestCreated(event, claim);
      return;
    case REVIEW_DECIDED_EVENT:
      await delivery.onReviewDecided(event);
      return;
    default:
      delivery.log(
        `Recorded Supernote event ${event.id} (${event.type}, ${event.item.kind} ${event.item.id}, ${event.item.status})`,
      );
  }
}
