import {
  Harness,
  buildRequestPrompt,
  buildReviewDecisionPrompt,
  fetchRequest,
  fetchReview,
  type BridgeEvent,
  type EventClaim,
  type EventStore,
} from "../core/index.ts";
import type { ModelSelection } from "./config";
import {
  identityForSession,
  messageIDForEvent,
  sessionIDForRequest,
  sessionIDFromOrigin,
} from "./identity";
import {
  OpenCodeClient,
  PromptDelivery,
  PromptOutcome,
} from "./opencode-client";

const OPEN_REQUEST_STATUS = "open";
const DECIDED_REVIEW_STATUSES = new Set(["approved", "changes_requested"]);

export interface DeliveryDependencies {
  bridgeApiURL: string;
  agentToken: string;
  sessionDirectory: string;
  model: ModelSelection | null;
  store: EventStore;
  openCode: OpenCodeClient;
  log: (message: string) => void;
}

export interface DeliveryHandlers {
  onRequestCreated: (event: BridgeEvent, claim: EventClaim) => Promise<void>;
  onReviewDecided: (event: BridgeEvent) => Promise<void>;
}

function requestTitle(requestID: string): string {
  return `Supernote request ${requestID}`;
}

/**
 * Build the two event handlers `processDelivery` calls. The AbortSignal is the
 * delivery's deadline: every bridge and OpenCode call shares it, so a slow
 * dependency cannot exceed the receiver's 30 second budget.
 */
export function createDeliveryHandlers(
  deps: DeliveryDependencies,
  signal: AbortSignal,
): DeliveryHandlers {
  return {
    // A new request starts an owned session, then prompts it with the request
    // instructions. The session id is derived from the request, so a retry
    // after a partial failure resumes the same session.
    async onRequestCreated(event, _claim) {
      const request = await fetchRequest(
        deps.bridgeApiURL,
        event.item.id,
        deps.agentToken,
        signal,
      );
      if (request.status !== OPEN_REQUEST_STATUS) {
        deps.log(
          `Supernote request ${request.id} is ${request.status}; no session started`,
        );
        return;
      }

      const sessionID = sessionIDForRequest(request.id);
      await deps.openCode.createSession(
        {
          id: sessionID,
          title: requestTitle(request.id),
          directory: deps.sessionDirectory,
          model: deps.model,
        },
        signal,
      );
      deps.store.setThreadID(event.id, sessionID);
      deps.log(
        `Started Supernote request session ${sessionID} for ${request.id}`,
      );

      const identity = identityForSession(sessionID);
      const outcome = await deps.openCode.prompt(
        sessionID,
        messageIDForEvent(event.id),
        buildRequestPrompt(
          Harness.OpenCode,
          deps.bridgeApiURL,
          { id: request.id, scope: request.scope },
          identity,
        ),
        PromptDelivery.Steer,
        signal,
      );

      // OpenCode answers 404 both for a missing session and for a session
      // directory OpenCode cannot open. Failing the delivery keeps the event
      // claimable, so the bridge retries instead of the request being marked
      // done and silently lost.
      if (outcome === PromptOutcome.SessionMissing) {
        throw new Error(
          `OpenCode has no promptable session ${sessionID} in ${deps.sessionDirectory}; the delivery will be retried`,
        );
      }
    },

    // A decided review is queued into the session that registered it. Only
    // origins this receiver owns are forwarded; Amp threads and raw request
    // ids belong to other receivers.
    async onReviewDecided(event) {
      const review = await fetchReview(
        deps.bridgeApiURL,
        event.item.id,
        deps.agentToken,
        signal,
      );
      if (!DECIDED_REVIEW_STATUSES.has(review.status)) {
        deps.log(
          `Supernote review ${review.id} is ${review.status}; nothing to forward`,
        );
        return;
      }

      const sessionID = sessionIDFromOrigin(review.origin);
      if (!sessionID) {
        deps.log(
          `Supernote review ${review.id} has a non-owned origin; nothing to forward`,
        );
        return;
      }

      const message = buildReviewDecisionPrompt(
        Harness.OpenCode,
        review,
        identityForSession(sessionID),
      );
      if (!message) {
        deps.log(
          `Supernote review ${review.id} is ${review.status}; nothing to forward`,
        );
        return;
      }

      const outcome = await deps.openCode.prompt(
        sessionID,
        messageIDForEvent(event.id),
        message,
        PromptDelivery.Queue,
        signal,
      );
      if (outcome === PromptOutcome.SessionMissing) {
        deps.log(
          `Supernote review ${review.id} targets missing session ${sessionID}; nothing to forward`,
        );
        return;
      }
      deps.log(
        `Forwarded Supernote review ${review.id} ${review.status} to ${sessionID}`,
      );
    },
  };
}
