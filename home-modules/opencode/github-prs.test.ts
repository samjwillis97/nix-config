import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  LISTENER_EVENTS,
  MAX_LISTENER_LINE_BYTES,
  WATCH_RECORD_VERSION,
  consumeListenerOutput,
  createWatchRecord,
  extractPrURL,
  parseListenerLine,
  parsePrIdentity,
  parsePrView,
  parseWatchRecord,
  reconcileWatch,
} from "./github-prs-core.ts";

const PR_URL = "https://github.com/acme/widgets/pull/42";
const OTHER_PR_URL = "https://github.com/acme/widgets/pull/43";
const SECRET_TITLE = "SECRET_TITLE_DO_NOT_LEAK";
const SECRET_BODY = "SECRET_REVIEW_BODY_DO_NOT_LEAK";
const HEAD_ONE = "1111111111111111111111111111111111111111";
const HEAD_TWO = "2222222222222222222222222222222222222222";

function checkRun(name, status, conclusion) {
  return {
    __typename: "CheckRun",
    name,
    status,
    conclusion,
    detailsUrl: "https://example.invalid/run",
  };
}

function statusContext(context, state) {
  return {
    __typename: "StatusContext",
    context,
    state,
    targetUrl: "https://example.invalid/status",
  };
}

function rawView(overrides = {}) {
  return {
    number: 42,
    url: PR_URL,
    title: SECRET_TITLE,
    state: "OPEN",
    isDraft: false,
    headRefOid: HEAD_ONE,
    reviews: [
      {
        id: "R_1",
        state: "CHANGES_REQUESTED",
        author: { login: "reviewer" },
        body: SECRET_BODY,
      },
    ],
    statusCheckRollup: [checkRun("build", "COMPLETED", "SUCCESS")],
    ...overrides,
  };
}

function snapshot(overrides = {}) {
  const parsed = parsePrView(rawView(overrides));
  assert.ok(parsed, "expected parsePrView to accept the fixture");
  return parsed;
}

function baseWatch(overrides = {}) {
  const record = createWatchRecord({
    prURL: PR_URL,
    sessionID: "ses_original",
    locationDirectory: "/work/tree-a",
    mode: "notify",
    now: 1_000,
  });
  return { ...record, ...overrides };
}

describe("pull request identity", () => {
  test("accepts a canonical pull request URL and canonicalizes trailing markup", () => {
    assert.deepEqual(parsePrIdentity(`${PR_URL}/`), {
      owner: "acme",
      repo: "widgets",
      number: 42,
      url: PR_URL,
      key: "watch/acme/widgets/42",
    });
    assert.equal(parsePrIdentity(`${PR_URL}?diff=split`)?.url, PR_URL);
  });

  test("rejects lookalike hosts, non-pull paths, and malformed URLs", () => {
    for (const value of [
      "https://github.com.evil.test/acme/widgets/pull/42",
      "http://github.com/acme/widgets/pull/42",
      "https://github.com/acme/widgets/issues/42",
      "https://github.com/acme/widgets/pull/not-a-number",
      "https://github.com/acme/widgets/pull/42/files",
      "not a url",
      "",
    ]) {
      assert.equal(parsePrIdentity(value), undefined, value);
    }
  });

  test("extracts the URL from gh pull request create output", () => {
    assert.equal(extractPrURL(`Creating pull request\n${PR_URL}\n`), PR_URL);
    assert.equal(extractPrURL("no pull request here"), undefined);
  });
});

describe("pull request snapshots", () => {
  test("normalizes check runs and status contexts without retaining check text", () => {
    const parsed = snapshot({
      statusCheckRollup: [
        checkRun("build", "COMPLETED", "SUCCESS"),
        checkRun("test", "IN_PROGRESS", null),
        statusContext("lint", "FAILURE"),
        statusContext("legacy", "SUCCESS"),
      ],
    });

    assert.equal(parsed.checks.total, 4);
    assert.equal(parsed.checks.pending, 1);
    assert.equal(parsed.checks.failing, 1);
    assert.equal(parsed.checks.state, "pending");
    assert.equal(parsed.checks.settled, false);
  });

  test("treats cancelled and timed out checks as failures once settled", () => {
    const parsed = snapshot({
      statusCheckRollup: [
        checkRun("build", "COMPLETED", "CANCELLED"),
        checkRun("test", "COMPLETED", "TIMED_OUT"),
        checkRun("lint", "COMPLETED", "SKIPPED"),
      ],
    });

    assert.equal(parsed.checks.pending, 0);
    assert.equal(parsed.checks.failing, 2);
    assert.equal(parsed.checks.state, "failure");
    assert.equal(parsed.checks.settled, true);
  });

  test("produces a stable check signature regardless of rollup order", () => {
    const first = snapshot({
      statusCheckRollup: [
        checkRun("a", "COMPLETED", "SUCCESS"),
        checkRun("b", "COMPLETED", "FAILURE"),
      ],
    });
    const second = snapshot({
      statusCheckRollup: [
        checkRun("b", "COMPLETED", "FAILURE"),
        checkRun("a", "COMPLETED", "SUCCESS"),
      ],
    });

    assert.equal(first.checks.signature, second.checks.signature);
  });

  test("deduplicates review identifiers and ignores review bodies and titles", () => {
    const parsed = snapshot({
      reviews: [
        { id: "R_2", state: "APPROVED", body: SECRET_BODY },
        { id: "R_1", state: "COMMENTED", body: SECRET_BODY },
        { id: "R_2", state: "APPROVED", body: SECRET_BODY },
      ],
    });

    assert.deepEqual(
      parsed.reviews.map((review) => review.id),
      ["R_1", "R_2"],
    );
    assert.equal(JSON.stringify(parsed).includes(SECRET_BODY), false);
    assert.equal(JSON.stringify(parsed).includes(SECRET_TITLE), false);
  });

  test("rejects snapshots that do not describe an open or closed pull request", () => {
    assert.equal(parsePrView(rawView({ number: "42" })), undefined);
    assert.equal(parsePrView(rawView({ state: "SOMETHING_ELSE" })), undefined);
    assert.equal(parsePrView(rawView({ headRefOid: "" })), undefined);
    assert.equal(parsePrView(null), undefined);
  });
});

describe("watch records", () => {
  test("round-trips a valid record and fills defaults", () => {
    const record = parseWatchRecord(baseWatch());
    assert.ok(record);
    assert.equal(record.version, WATCH_RECORD_VERSION);
    assert.equal(record.active, true);
    assert.equal(record.initialized, false);
    assert.equal(record.checkState, "none");
  });

  test("rejects records with invalid modes, URLs, and check states", () => {
    assert.equal(
      parseWatchRecord({ ...baseWatch(), mode: "sometimes" }),
      undefined,
    );
    assert.equal(
      parseWatchRecord({
        ...baseWatch(),
        prURL: "https://example.test/x/pull/1",
      }),
      undefined,
    );
    assert.equal(
      parseWatchRecord({ ...baseWatch(), checkState: "flaky" }),
      undefined,
    );
    assert.equal(
      parseWatchRecord({ ...baseWatch(), reviewIDs: ["R_1", 4] }),
      undefined,
    );
    assert.equal(parseWatchRecord(undefined), undefined);
  });
});

describe("reconciliation", () => {
  test("records the first snapshot silently as a baseline", () => {
    const result = reconcileWatch(baseWatch(), snapshot(), 2_000);

    assert.equal(result.baseline, true);
    assert.deepEqual(result.events, []);
    assert.equal(result.watch.initialized, true);
    assert.deepEqual(result.watch.reviewIDs, ["R_1"]);
    assert.equal(result.watch.headSHA, HEAD_ONE);
    assert.equal(result.watch.checkState, "success");
    assert.equal(
      result.watch.checkSignature,
      `${HEAD_ONE}|check-run:build=success`,
    );
    assert.equal(result.stop, false);
  });

  test("emits one structured event for new reviews and no text from the review body", () => {
    const watch = baseWatch({
      initialized: true,
      reviewIDs: ["R_0"],
      headSHA: HEAD_ONE,
      checkSignature: `${HEAD_ONE}|check-run:build=success`,
      checkState: "success",
    });
    const result = reconcileWatch(watch, snapshot(), 3_000);

    assert.equal(result.events.length, 1);
    assert.equal(result.events[0].kind, "review");
    assert.equal(result.events[0].actionable, true);
    assert.match(result.events[0].text, /New review/);
    assert.equal(result.events[0].text.includes(SECRET_BODY), false);
    assert.equal(result.events[0].prompt.includes(SECRET_BODY), false);
    assert.equal(result.events[0].prompt.includes(SECRET_TITLE), false);
    assert.deepEqual(result.watch.reviewIDs, ["R_1"]);
  });

  test("does not report the same review or check signature twice", () => {
    const first = reconcileWatch(
      baseWatch({
        initialized: true,
        reviewIDs: [],
        headSHA: HEAD_ONE,
        checkSignature: `${HEAD_ONE}|check-run:build=success`,
        checkState: "success",
      }),
      snapshot(),
      3_000,
    );
    assert.equal(
      first.events.filter((event) => event.kind === "review").length,
      1,
    );

    const second = reconcileWatch(first.watch, snapshot(), 4_000);
    assert.deepEqual(second.events, []);
  });

  test("coalesces pending checks and reports only after the aggregate settles", () => {
    const watch = baseWatch({
      initialized: true,
      reviewIDs: ["R_1"],
      headSHA: HEAD_ONE,
    });
    const pending = reconcileWatch(
      watch,
      snapshot({ statusCheckRollup: [checkRun("build", "IN_PROGRESS", null)] }),
      3_000,
    );
    assert.deepEqual(pending.events, []);
    assert.equal(pending.watch.checkSignature, null);

    const failed = reconcileWatch(
      pending.watch,
      snapshot({
        statusCheckRollup: [checkRun("build", "COMPLETED", "FAILURE")],
      }),
      4_000,
    );
    assert.equal(failed.events.length, 1);
    assert.equal(failed.events[0].kind, "checks");
    assert.equal(failed.events[0].actionable, true);
    assert.match(failed.events[0].text, /CI failed/);

    const unchanged = reconcileWatch(
      failed.watch,
      snapshot({
        statusCheckRollup: [checkRun("build", "COMPLETED", "FAILURE")],
      }),
      5_000,
    );
    assert.deepEqual(unchanged.events, []);
  });

  test("reports a settled check result for a new head once without a bare head notification", () => {
    const watch = baseWatch({
      initialized: true,
      reviewIDs: ["R_1"],
      headSHA: HEAD_ONE,
      checkSignature: `${HEAD_ONE}|check-run:build=failure`,
      checkState: "failure",
    });

    const headOnly = reconcileWatch(
      watch,
      snapshot({
        headRefOid: HEAD_TWO,
        statusCheckRollup: [checkRun("build", "IN_PROGRESS", null)],
      }),
      3_000,
    );
    assert.deepEqual(headOnly.events, []);
    assert.equal(headOnly.watch.headSHA, HEAD_TWO);
    assert.equal(headOnly.watch.checkSignature, watch.checkSignature);

    const passed = reconcileWatch(
      headOnly.watch,
      snapshot({ headRefOid: HEAD_TWO }),
      4_000,
    );
    assert.equal(passed.events.length, 1);
    assert.equal(passed.events[0].text.includes("CI passed"), true);
    assert.equal(passed.events[0].actionable, false);

    const repeated = reconcileWatch(
      passed.watch,
      snapshot({ headRefOid: HEAD_TWO }),
      5_000,
    );
    assert.deepEqual(repeated.events, []);
  });

  test("records a merged pull request as a silent baseline the first time", () => {
    const result = reconcileWatch(
      baseWatch(),
      snapshot({ state: "MERGED" }),
      2_000,
    );

    assert.equal(result.baseline, true);
    assert.deepEqual(result.events, []);
    assert.equal(result.stop, true);
    assert.equal(result.watch.active, false);
    assert.equal(result.watch.inactiveReason, "merged");
  });

  test("emits one final synthetic-style event when an active watch merges and then stops", () => {
    const watch = baseWatch({
      initialized: true,
      reviewIDs: ["R_1"],
      headSHA: HEAD_ONE,
      checkSignature: `${HEAD_ONE}|check-run:build=success`,
      checkState: "success",
    });

    const result = reconcileWatch(watch, snapshot({ state: "MERGED" }), 3_000);
    assert.equal(result.stop, true);
    assert.equal(result.watch.active, false);
    assert.equal(result.events.length, 1);
    assert.equal(result.events[0].kind, "closed");
    assert.equal(result.events[0].actionable, false);
    assert.match(result.events[0].text, /merged/);

    const again = reconcileWatch(
      result.watch,
      snapshot({ state: "MERGED" }),
      4_000,
    );
    assert.deepEqual(again.events, []);
  });

  test("reports a closed pull request as closed rather than merged", () => {
    const result = reconcileWatch(
      baseWatch({ initialized: true, reviewIDs: ["R_1"], headSHA: HEAD_ONE }),
      snapshot({ state: "CLOSED" }),
      3_000,
    );

    assert.equal(result.watch.inactiveReason, "closed");
    assert.match(result.events[0].text, /closed/);
    assert.equal(result.stop, true);
  });
});

describe("listener events", () => {
  test("parses only the wakeup event types the listener subscribes to", () => {
    for (const type of LISTENER_EVENTS) {
      assert.deepEqual(
        parseListenerLine(
          JSON.stringify({
            type,
            data: { api_url: "https://example.invalid" },
          }),
        ),
        {
          type,
        },
      );
    }

    assert.equal(parseListenerLine("not json"), undefined);
    assert.equal(
      parseListenerLine(
        JSON.stringify({ type: "com.github.pull_request.comment.created.v1" }),
      ),
      undefined,
    );
    assert.equal(parseListenerLine(""), undefined);
  });

  test("consumes complete lines and keeps an incomplete trailing line", () => {
    const type = LISTENER_EVENTS[0];
    const first = consumeListenerOutput(
      "",
      `${JSON.stringify({ type })}\nnot-json\n{"type":`,
    );
    assert.deepEqual(first.events, [{ type }]);
    assert.equal(first.rest, '{"type":');

    const second = consumeListenerOutput(
      first.rest,
      `"${LISTENER_EVENTS[1]}"}\n`,
    );
    assert.deepEqual(second.events, [{ type: LISTENER_EVENTS[1] }]);
    assert.equal(second.rest, "");
  });

  test("drops overlong unterminated lines instead of buffering them forever", () => {
    const result = consumeListenerOutput(
      "",
      "x".repeat(MAX_LISTENER_LINE_BYTES + 1),
    );
    assert.deepEqual(result.events, []);
    assert.equal(result.rest, "");
  });
});
