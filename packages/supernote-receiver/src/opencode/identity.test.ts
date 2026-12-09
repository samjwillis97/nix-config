import { describe, expect, test } from "bun:test";
import {
  identityForSession,
  messageIDForEvent,
  sessionIDForRequest,
  sessionIDFromOrigin,
} from "./identity";

// Tests origin parsing: only `opencode:session:<ses…>` identities belong to
// this receiver; Amp URLs and request ids must be rejected.
describe("session identity parsing", () => {
  test("accepts a canonical OpenCode session identity", () => {
    expect(sessionIDFromOrigin("opencode:session:ses_abc123")).toBe(
      "ses_abc123",
    );
    expect(sessionIDFromOrigin("opencode:session:sesABC-_9")).toBe("sesABC-_9");
  });

  test("rejects Amp thread URLs, request ids, and near misses", () => {
    const rejected = [
      "https://ampcode.com/threads/T-01a24d54-a023-7776-8d4e-455698a7e769",
      "request:req_0123456789abcdef",
      "opencode:session:abc123",
      "opencode:session:ses",
      "opencode:session:",
      "opencode:session:ses_abc123/extra",
      "opencode:session:ses_abc123\n",
      "opencode:session:ses_abc 123",
      " opencode:session:ses_abc123",
      `opencode:session:ses_${"a".repeat(129)}`,
    ];
    for (const origin of rejected) {
      expect(sessionIDFromOrigin(origin)).toBeNull();
    }
  });

  test("round-trips request and event ids through session, identity, and message ids", () => {
    const sessionID = sessionIDForRequest("req_0123456789abcdef");
    expect(sessionID).toBe("ses_sn_req_0123456789abcdef");
    expect(identityForSession(sessionID)).toBe(
      "opencode:session:ses_sn_req_0123456789abcdef",
    );
    expect(sessionIDFromOrigin(identityForSession(sessionID))).toBe(sessionID);
    expect(messageIDForEvent("evt_0123456789abcdef")).toBe(
      "msg_sn_evt_0123456789abcdef",
    );
  });
});
