// Session identities are the OpenCode counterpart of Amp thread URLs. A review
// records the identity of the agent that produced it; the receiver sends the
// decision back to that same session.

const SESSION_ID_PREFIX = "ses";
export const SESSION_ID_FOR_REQUEST_PREFIX = "ses_sn_";
export const MESSAGE_ID_FOR_EVENT_PREFIX = "msg_sn_";
export const SESSION_IDENTITY_PREFIX = "opencode:session:";

// OpenCode session ids start with "ses"; the receiver appends its own marker
// so request sessions are distinguishable from interactive ones.
const SESSION_ID_PATTERN = /^ses[A-Za-z0-9_-]{1,128}$/;

export function sessionIDForRequest(requestID: string): string {
  return `${SESSION_ID_FOR_REQUEST_PREFIX}${requestID}`;
}

export function messageIDForEvent(eventID: string): string {
  return `${MESSAGE_ID_FOR_EVENT_PREFIX}${eventID}`;
}

export function identityForSession(sessionID: string): string {
  return `${SESSION_IDENTITY_PREFIX}${sessionID}`;
}

/**
 * Parse a bridge review origin back into the OpenCode session that registered
 * the review. The parser is strict: Amp thread URLs and request ids are not
 * owned by this receiver and must be ignored.
 */
export function sessionIDFromOrigin(origin: string): string | null {
  if (!origin.startsWith(SESSION_IDENTITY_PREFIX)) {
    return null;
  }

  const sessionID = origin.slice(SESSION_IDENTITY_PREFIX.length);
  if (!SESSION_ID_PATTERN.test(sessionID)) {
    return null;
  }

  return sessionID;
}
