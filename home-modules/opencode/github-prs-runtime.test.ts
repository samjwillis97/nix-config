import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  LISTENER_EVENTS,
  createWatchRecord,
  parsePrIdentity,
  parseWatchRecord,
} from "./github-prs-core.ts";
import { createSetup } from "./github-prs-runtime.ts";

const PR_URL = "https://github.com/acme/widgets/pull/42";
const OTHER_PR_URL = "https://github.com/acme/widgets/pull/43";
const SESSION = "ses_primary";
const OTHER_SESSION = "ses_other";
const WORKTREE = "/work/tree-feature";
const OTHER_WORKTREE = "/work/tree-other";
const HEAD_ONE = "1111111111111111111111111111111111111111";
const HEAD_TWO = "2222222222222222222222222222222222222222";
const SECRET_TITLE = "SECRET_TITLE_DO_NOT_LEAK";
const SECRET_BODY = "SECRET_REVIEW_BODY_DO_NOT_LEAK";

const DEFAULT_OPTIONS = {
  pollMs: 1_000,
  debounceMs: 25,
  restartMinMs: 100,
  restartMaxMs: 300,
};

const TOOL_CREATE = "github_prs_create_pr";
const TOOL_WATCH = "github_prs_watch_pr";
const TOOL_UNWATCH = "github_prs_unwatch_pr";
const TOOL_STATUS = "github_prs_watch_status";

// A deterministic timer queue. `advance` runs due callbacks and then drains
// microtasks so asynchronous reconciliation finishes before the next timer.
function createClock() {
  let now = 0;
  let nextID = 1;
  const pending = new Map();

  const timers = {
    now: () => now,
    set: (callback, delay) => {
      const id = nextID++;
      pending.set(id, { id, at: now + Math.max(0, delay), callback });
      return id;
    },
    clear: (handle) => {
      pending.delete(handle);
    },
  };

  async function settle() {
    for (let index = 0; index < 50; index++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  async function advance(milliseconds) {
    const target = now + milliseconds;
    while (true) {
      let next;
      for (const timer of pending.values()) {
        if (timer.at > target) {
          continue;
        }
        if (
          !next ||
          timer.at < next.at ||
          (timer.at === next.at && timer.id < next.id)
        ) {
          next = timer;
        }
      }

      if (!next) {
        break;
      }

      pending.delete(next.id);
      now = next.at;
      next.callback();
      await settle();
    }

    now = target;
    await settle();
  }

  return { timers, advance, pendingCount: () => pending.size };
}

// Minimal child process double. Tests emit stdout, exit, and error events
// directly so no process or network is involved.
function createSpawner() {
  const processes = [];

  const spawn = (file, args, options) => {
    const stdoutListeners = [];
    const exitListeners = [];
    const errorListeners = [];
    const process = {
      file,
      args,
      options,
      killed: false,
      onStdout: (listener) => stdoutListeners.push(listener),
      onExit: (listener) => exitListeners.push(listener),
      onError: (listener) => errorListeners.push(listener),
      kill: () => {
        process.killed = true;
        for (const listener of exitListeners) {
          listener(0, "SIGTERM");
        }
      },
      emitStdout: (chunk) => {
        for (const listener of stdoutListeners) {
          listener(chunk);
        }
      },
      emitExit: (code) => {
        for (const listener of exitListeners) {
          listener(code, null);
        }
      },
      emitError: (error) => {
        for (const listener of errorListeners) {
          listener(error);
        }
      },
    };

    processes.push(process);
    return process;
  };

  return { spawn, processes };
}

function createExec(resolve) {
  const calls = [];
  const exec = async (file, args, options) => {
    const call = { file, args, options };
    calls.push(call);
    return resolve(call);
  };

  return { exec, calls };
}

function review(id, state = "COMMENTED") {
  return { id, state, author: { login: "reviewer" }, body: SECRET_BODY };
}

function checkRun(name, status, conclusion) {
  return { __typename: "CheckRun", name, status, conclusion };
}

function prView(overrides = {}) {
  return {
    number: 42,
    url: PR_URL,
    title: SECRET_TITLE,
    state: "OPEN",
    isDraft: false,
    headRefOid: HEAD_ONE,
    reviews: [],
    statusCheckRollup: [],
    ...overrides,
  };
}

function createHarness(options) {
  const directory = options.directory ?? WORKTREE;
  const sessions = options.sessions ?? {
    [SESSION]: { directory },
    [OTHER_SESSION]: { directory: OTHER_WORKTREE },
  };
  const storage = options.storage ?? new Map();
  const calls = {
    sessionGets: [],
    prompts: [],
    synthetics: [],
    failSynthetic: false,
    failPrompt: false,
  };
  const tools = new Map();

  const ctx = {
    location: { directory },
    options: options.runtimeOptions ?? DEFAULT_OPTIONS,
    storage: {
      get: async (key) => storage.get(key),
      set: async (key, value) => {
        storage.set(key, value);
      },
      remove: async (key) => {
        storage.delete(key);
      },
      scan: async ({ prefix, after, limit = 100 }) => {
        const keys = [...storage.keys()]
          .filter(
            (key) =>
              key.startsWith(prefix) && (after === undefined || key > after),
          )
          .sort();
        const page = keys.slice(0, limit);
        return {
          entries: page.map((key) => ({ key, value: storage.get(key) })),
          next: keys.length > page.length ? page[page.length - 1] : undefined,
        };
      },
    },
    session: {
      get: async ({ sessionID }) => {
        calls.sessionGets.push(sessionID);
        const session = sessions[sessionID];
        if (!session) {
          throw new Error("session not found");
        }
        return { id: sessionID, location: { directory: session.directory } };
      },
      prompt: async (input) => {
        calls.prompts.push(input);
        if (calls.failPrompt) {
          throw new Error("session is gone");
        }
        return {};
      },
      synthetic: async (input) => {
        calls.synthetics.push(input);
        if (calls.failSynthetic) {
          throw new Error("session is gone");
        }
        return {};
      },
    },
    tool: {
      transform: async (callback) => {
        callback({
          namespace: () => {},
          add: (tool) =>
            tools.set(`${tool.options.namespace}_${tool.name}`, tool),
        });
        return { dispose: async () => {} };
      },
    },
  };

  return { ctx, storage, calls, tools, directory };
}

function setupFor(harness, dependencies) {
  const setup = createSetup({
    gh: "/fake/gh",
    execFile: dependencies.exec,
    spawnListener: dependencies.spawn,
    timers: dependencies.clock.timers,
  });
  return setup(harness.ctx);
}

function watchKey(url = PR_URL) {
  return parsePrIdentity(url).key;
}

function storedWatch(storage, url = PR_URL) {
  return parseWatchRecord(storage.get(watchKey(url)));
}

function reviewEventLine(type = LISTENER_EVENTS[0]) {
  return `${JSON.stringify({ type, data: { api_url: "https://example.invalid" } })}\n`;
}

// Creates a harness and runtime wired to one mutable `gh pr view` response.
function watchHarness(initialView, options = {}) {
  const clock = createClock();
  const spawner = createSpawner();
  const state = { view: initialView };
  const exec = createExec((call) => {
    if (call.args[0] === "pr" && call.args[1] === "view") {
      return { stdout: JSON.stringify(state.view), stderr: "" };
    }
    throw new Error(`unexpected gh invocation: ${call.args.join(" ")}`);
  });
  const harness = createHarness({ ...options, storage: options.storage });
  const dependencies = { clock, spawn: spawner.spawn, exec: exec.exec };

  return { clock, spawner, exec, state, harness, dependencies };
}

describe("create_pr", () => {
  test("creates in the session worktree and starts a silent watch", async () => {
    const clock = createClock();
    const spawner = createSpawner();
    const exec = createExec((call) => {
      if (call.args[0] === "pr" && call.args[1] === "create") {
        return { stdout: `${PR_URL}\n`, stderr: "" };
      }
      if (call.args[0] === "pr" && call.args[1] === "view") {
        return {
          stdout: JSON.stringify(prView({ reviews: [review("R_0")] })),
          stderr: "",
        };
      }
      throw new Error("unexpected gh invocation");
    });
    const harness = createHarness({});
    const cleanup = await setupFor(harness, {
      clock,
      spawn: spawner.spawn,
      exec: exec.exec,
    });

    const result = await harness.tools.get(TOOL_CREATE).execute(
      {
        title: "Fix widgets",
        body: "Body text",
        base: "main",
        mode: "follow-through",
      },
      { sessionID: SESSION },
    );

    assert.match(result.content, /github\.com\/acme\/widgets\/pull\/42/);

    const createCall = exec.calls.find((call) => call.args[1] === "create");
    assert.ok(createCall);
    assert.equal(createCall.options.cwd, WORKTREE);
    assert.deepEqual(createCall.args.slice(0, 4), [
      "pr",
      "create",
      "--title",
      "Fix widgets",
    ]);
    assert.ok(createCall.args.includes("--body"));
    assert.equal(
      createCall.args[createCall.args.indexOf("--body") + 1],
      "Body text",
    );
    assert.ok(!createCall.args.includes("--json"));

    const listener = spawner.processes[0];
    assert.ok(listener);
    assert.equal(listener.args[0], "event");
    assert.equal(listener.args[1], "listen");
    assert.ok(listener.args.includes("--follow"));
    assert.equal(
      listener.args[listener.args.indexOf("--resource") + 1],
      PR_URL,
    );
    assert.equal(
      listener.args.filter((arg) => arg === "--event").length,
      LISTENER_EVENTS.length,
    );
    for (const event of LISTENER_EVENTS) {
      assert.ok(listener.args.includes(event));
    }
    assert.equal(listener.options.cwd, WORKTREE);

    await clock.advance(0);

    const record = storedWatch(harness.storage);
    assert.ok(record);
    assert.equal(record.active, true);
    assert.equal(record.initialized, true);
    assert.equal(record.mode, "follow-through");
    assert.equal(record.locationDirectory, WORKTREE);
    assert.equal(record.sessionID, SESSION);
    assert.deepEqual(record.reviewIDs, ["R_0"]);
    assert.equal(record.headSHA, HEAD_ONE);

    // The first reconciliation is a silent baseline.
    assert.equal(harness.calls.synthetics.length, 0);
    assert.equal(harness.calls.prompts.length, 0);

    const status = await harness.tools
      .get(TOOL_STATUS)
      .execute({ url: PR_URL }, { sessionID: SESSION });
    const statusBody = JSON.parse(status.content);
    assert.equal(statusBody.found, true);
    assert.equal(statusBody.active, true);
    assert.equal(statusBody.monitoredHere, true);
    assert.equal(statusBody.reviewCount, 1);

    await cleanup();
  });
});

describe("watch routing", () => {
  // Verify omitted modes are safe and a transient delivery failure retries the
  // same event without advancing the persisted baseline or duplicating a message.
  test("defaults to notify and retries delivery with a stable message ID", async () => {
    const fixture = watchHarness(prView({ reviews: [review("R_0")] }));
    const cleanup = await setupFor(fixture.harness, fixture.dependencies);

    await fixture.harness.tools
      .get(TOOL_WATCH)
      .execute({ url: PR_URL }, { sessionID: SESSION });
    await fixture.clock.advance(0);
    assert.equal(storedWatch(fixture.harness.storage).mode, "notify");

    fixture.state.view = prView({ reviews: [review("R_0"), review("R_1")] });
    fixture.harness.calls.failSynthetic = true;
    await fixture.clock.advance(DEFAULT_OPTIONS.pollMs);

    assert.equal(fixture.harness.calls.synthetics.length, 1);
    assert.deepEqual(storedWatch(fixture.harness.storage).reviewIDs, ["R_0"]);
    const firstAttempt = fixture.harness.calls.synthetics[0];
    assert.match(firstAttempt.id, /^msg_/);

    fixture.harness.calls.failSynthetic = false;
    await fixture.clock.advance(DEFAULT_OPTIONS.pollMs);

    assert.equal(fixture.harness.calls.synthetics.length, 2);
    assert.equal(fixture.harness.calls.synthetics[1].id, firstAttempt.id);
    assert.deepEqual(storedWatch(fixture.harness.storage).reviewIDs, [
      "R_0",
      "R_1",
    ]);

    await fixture.clock.advance(DEFAULT_OPTIONS.pollMs);
    assert.equal(fixture.harness.calls.synthetics.length, 2);

    await cleanup();
  });

  test("notify mode sends synthetic messages and never raw review text", async () => {
    const fixture = watchHarness(prView({ reviews: [review("R_0")] }));
    const cleanup = await setupFor(fixture.harness, fixture.dependencies);

    await fixture.harness.tools
      .get(TOOL_WATCH)
      .execute({ url: PR_URL, mode: "notify" }, { sessionID: SESSION });
    await fixture.clock.advance(0);
    assert.equal(fixture.harness.calls.synthetics.length, 0);

    // Watching the same binding again must not start a second listener.
    await fixture.harness.tools
      .get(TOOL_WATCH)
      .execute({ url: PR_URL, mode: "notify" }, { sessionID: SESSION });
    assert.equal(fixture.spawner.processes.length, 1);
    assert.equal([...fixture.harness.storage.keys()].length, 1);

    fixture.state.view = prView({
      reviews: [review("R_0"), review("R_1", "CHANGES_REQUESTED")],
    });
    fixture.spawner.processes[0].emitStdout(reviewEventLine());
    await fixture.clock.advance(DEFAULT_OPTIONS.debounceMs);

    assert.equal(fixture.harness.calls.prompts.length, 0);
    assert.equal(fixture.harness.calls.synthetics.length, 1);
    const message = fixture.harness.calls.synthetics[0];
    assert.equal(message.sessionID, SESSION);
    assert.match(message.text, /New review/);
    assert.equal(message.text.includes(SECRET_BODY), false);
    assert.equal(message.text.includes(SECRET_TITLE), false);

    // Replaying the same event and snapshot is deduplicated.
    fixture.spawner.processes[0].emitStdout(reviewEventLine());
    await fixture.clock.advance(DEFAULT_OPTIONS.debounceMs);
    assert.equal(fixture.harness.calls.synthetics.length, 1);

    await cleanup();
  });

  test("updating the mode keeps the listener and reroutes future events", async () => {
    const fixture = watchHarness(prView({ reviews: [review("R_0")] }));
    const cleanup = await setupFor(fixture.harness, fixture.dependencies);

    await fixture.harness.tools
      .get(TOOL_WATCH)
      .execute({ url: PR_URL, mode: "notify" }, { sessionID: SESSION });
    await fixture.clock.advance(0);

    await fixture.harness.tools
      .get(TOOL_WATCH)
      .execute({ url: PR_URL, mode: "follow-through" }, { sessionID: SESSION });
    assert.equal(fixture.spawner.processes.length, 1);
    assert.equal(storedWatch(fixture.harness.storage).mode, "follow-through");

    fixture.state.view = prView({ reviews: [review("R_0"), review("R_1")] });
    fixture.spawner.processes[0].emitStdout(reviewEventLine());
    await fixture.clock.advance(DEFAULT_OPTIONS.debounceMs);

    assert.equal(fixture.harness.calls.synthetics.length, 0);
    assert.equal(fixture.harness.calls.prompts.length, 1);
    assert.equal(fixture.harness.calls.prompts[0].delivery, "queue");

    await cleanup();
  });

  test("follow-through mode queues prompts for reviews and failing checks", async () => {
    const fixture = watchHarness(prView({ reviews: [review("R_0")] }));
    const cleanup = await setupFor(fixture.harness, fixture.dependencies);

    await fixture.harness.tools
      .get(TOOL_WATCH)
      .execute({ url: PR_URL, mode: "follow-through" }, { sessionID: SESSION });
    await fixture.clock.advance(0);

    fixture.state.view = prView({
      reviews: [review("R_0"), review("R_1", "CHANGES_REQUESTED")],
      statusCheckRollup: [checkRun("build", "COMPLETED", "FAILURE")],
    });
    await fixture.clock.advance(DEFAULT_OPTIONS.pollMs);

    assert.equal(fixture.harness.calls.prompts.length, 2);
    for (const prompt of fixture.harness.calls.prompts) {
      assert.equal(prompt.sessionID, SESSION);
      assert.equal(prompt.delivery, "queue");
      assert.equal(prompt.text.includes(SECRET_BODY), false);
      assert.equal(prompt.text.includes(SECRET_TITLE), false);
    }
    assert.match(fixture.harness.calls.prompts[0].text, /New review/);
    assert.match(fixture.harness.calls.prompts[1].text, /CI failed/);
    assert.equal(fixture.harness.calls.synthetics.length, 0);

    // A settled success after a failure is informational, not a model turn.
    fixture.state.view = prView({
      reviews: [review("R_0"), review("R_1", "CHANGES_REQUESTED")],
      statusCheckRollup: [checkRun("build", "COMPLETED", "SUCCESS")],
    });
    await fixture.clock.advance(DEFAULT_OPTIONS.pollMs);
    assert.equal(fixture.harness.calls.prompts.length, 2);
    assert.equal(fixture.harness.calls.synthetics.length, 1);
    assert.match(fixture.harness.calls.synthetics[0].text, /CI passed/);

    await cleanup();
  });
});

describe("check coalescing", () => {
  test("waits for pending checks, deduplicates a settled result, and reports a new head once", async () => {
    const fixture = watchHarness(
      prView({ statusCheckRollup: [checkRun("build", "IN_PROGRESS", null)] }),
    );
    const cleanup = await setupFor(fixture.harness, fixture.dependencies);

    await fixture.harness.tools
      .get(TOOL_WATCH)
      .execute({ url: PR_URL, mode: "follow-through" }, { sessionID: SESSION });
    await fixture.clock.advance(0);

    // Still pending: no notification.
    await fixture.clock.advance(DEFAULT_OPTIONS.pollMs);
    assert.equal(fixture.harness.calls.prompts.length, 0);
    assert.equal(fixture.harness.calls.synthetics.length, 0);

    // Settled failure: exactly one prompt.
    fixture.state.view = prView({
      statusCheckRollup: [checkRun("build", "COMPLETED", "FAILURE")],
    });
    await fixture.clock.advance(DEFAULT_OPTIONS.pollMs);
    assert.equal(fixture.harness.calls.prompts.length, 1);
    assert.match(fixture.harness.calls.prompts[0].text, /CI failed/);

    // Same aggregate signature: no duplicate.
    await fixture.clock.advance(DEFAULT_OPTIONS.pollMs);
    assert.equal(fixture.harness.calls.prompts.length, 1);

    // A new head with a settled success reports once, without a bare head event.
    fixture.state.view = prView({
      headRefOid: HEAD_TWO,
      statusCheckRollup: [checkRun("build", "COMPLETED", "SUCCESS")],
    });
    await fixture.clock.advance(DEFAULT_OPTIONS.pollMs);
    assert.equal(fixture.harness.calls.prompts.length, 1);
    assert.equal(fixture.harness.calls.synthetics.length, 1);
    assert.match(fixture.harness.calls.synthetics[0].text, /CI passed/);

    await fixture.clock.advance(DEFAULT_OPTIONS.pollMs);
    assert.equal(fixture.harness.calls.synthetics.length, 1);

    await cleanup();
  });
});

describe("lifecycle", () => {
  test("reports a merge once, stops monitoring, and keeps the final record", async () => {
    const fixture = watchHarness(prView());
    const cleanup = await setupFor(fixture.harness, fixture.dependencies);

    await fixture.harness.tools
      .get(TOOL_WATCH)
      .execute({ url: PR_URL, mode: "follow-through" }, { sessionID: SESSION });
    await fixture.clock.advance(0);

    fixture.state.view = prView({ state: "MERGED" });
    await fixture.clock.advance(DEFAULT_OPTIONS.pollMs);

    assert.equal(fixture.harness.calls.prompts.length, 0);
    assert.equal(fixture.harness.calls.synthetics.length, 1);
    assert.match(fixture.harness.calls.synthetics[0].text, /merged/);
    assert.equal(fixture.spawner.processes[0].killed, true);

    const record = storedWatch(fixture.harness.storage);
    assert.equal(record.active, false);
    assert.equal(record.inactiveReason, "merged");

    const viewCalls = fixture.exec.calls.filter(
      (call) => call.args[1] === "view",
    ).length;
    await fixture.clock.advance(DEFAULT_OPTIONS.pollMs * 5);
    assert.equal(
      fixture.exec.calls.filter((call) => call.args[1] === "view").length,
      viewCalls,
    );
    assert.equal(fixture.spawner.processes.length, 1);

    await cleanup();
  });

  test("unwatch removes storage and stops the listener", async () => {
    const fixture = watchHarness(prView());
    const cleanup = await setupFor(fixture.harness, fixture.dependencies);

    await fixture.harness.tools
      .get(TOOL_WATCH)
      .execute({ url: PR_URL, mode: "notify" }, { sessionID: SESSION });
    await fixture.clock.advance(0);
    assert.equal(fixture.spawner.processes[0].killed, false);

    const result = await fixture.harness.tools
      .get(TOOL_UNWATCH)
      .execute({ url: PR_URL }, { sessionID: SESSION });
    assert.match(result.content, /removed/);

    assert.equal(fixture.harness.storage.has(watchKey()), false);
    assert.equal(fixture.spawner.processes[0].killed, true);

    const viewCalls = fixture.exec.calls.filter(
      (call) => call.args[1] === "view",
    ).length;
    await fixture.clock.advance(DEFAULT_OPTIONS.pollMs * 2);
    assert.equal(
      fixture.exec.calls.filter((call) => call.args[1] === "view").length,
      viewCalls,
    );

    await cleanup();
  });
});

describe("restart and location guards", () => {
  test("resumes only watches bound to this location and reports offline changes", async () => {
    const storage = new Map();
    const local = {
      ...createWatchRecord({
        prURL: PR_URL,
        sessionID: SESSION,
        locationDirectory: WORKTREE,
        mode: "notify",
        now: 10,
      }),
      initialized: true,
      reviewIDs: ["R_1"],
      headSHA: HEAD_ONE,
      checkSignature: null,
      checkState: "none",
    };
    const remote = {
      ...createWatchRecord({
        prURL: OTHER_PR_URL,
        sessionID: OTHER_SESSION,
        locationDirectory: OTHER_WORKTREE,
        mode: "notify",
        now: 10,
      }),
      initialized: true,
      reviewIDs: ["R_1"],
      headSHA: HEAD_ONE,
      checkSignature: null,
      checkState: "none",
    };
    storage.set(watchKey(PR_URL), local);
    storage.set(watchKey(OTHER_PR_URL), remote);

    const fixture = watchHarness(
      prView({ reviews: [review("R_1"), review("R_2", "APPROVED")] }),
      { storage },
    );
    const cleanup = await setupFor(fixture.harness, fixture.dependencies);

    await fixture.clock.advance(0);

    assert.equal(fixture.spawner.processes.length, 1);
    const listener = fixture.spawner.processes[0];
    assert.equal(
      listener.args[listener.args.indexOf("--resource") + 1],
      PR_URL,
    );
    assert.equal(listener.options.cwd, WORKTREE);

    assert.equal(fixture.harness.calls.synthetics.length, 1);
    assert.equal(fixture.harness.calls.synthetics[0].sessionID, SESSION);
    assert.match(fixture.harness.calls.synthetics[0].text, /New review/);

    const localRecord = storedWatch(storage, PR_URL);
    assert.deepEqual(localRecord.reviewIDs, ["R_1", "R_2"]);
    assert.equal(localRecord.active, true);

    const remoteRecord = storedWatch(storage, OTHER_PR_URL);
    assert.equal(remoteRecord.active, true);
    assert.deepEqual(remoteRecord.reviewIDs, ["R_1"]);

    await cleanup();
  });

  test("ignores records for other locations and malformed stored records", async () => {
    const storage = new Map();
    const remote = {
      ...createWatchRecord({
        prURL: PR_URL,
        sessionID: SESSION,
        locationDirectory: OTHER_WORKTREE,
        mode: "notify",
        now: 10,
      }),
      initialized: true,
    };
    storage.set(watchKey(PR_URL), remote);
    storage.set("watch/broken/record/1", { not: "a watch" });

    const fixture = watchHarness(prView(), { storage });
    const cleanup = await setupFor(fixture.harness, fixture.dependencies);

    await fixture.clock.advance(0);

    assert.equal(fixture.spawner.processes.length, 0);
    assert.equal(fixture.exec.calls.length, 0);
    assert.equal(fixture.harness.calls.sessionGets.length, 0);

    await cleanup();
  });

  test("a watch rebind stops the old listener and lets the owning location resume it", async () => {
    const storage = new Map();
    const clock = createClock();
    const spawner = createSpawner();
    const exec = createExec((call) => {
      if (call.args[0] === "pr" && call.args[1] === "view") {
        return { stdout: JSON.stringify(prView()), stderr: "" };
      }
      throw new Error("unexpected gh invocation");
    });
    const harnessA = createHarness({
      directory: WORKTREE,
      storage,
      sessions: {
        [SESSION]: { directory: WORKTREE },
        [OTHER_SESSION]: { directory: OTHER_WORKTREE },
      },
    });
    const cleanupA = await setupFor(harnessA, {
      clock,
      spawn: spawner.spawn,
      exec: exec.exec,
    });

    await harnessA.tools
      .get(TOOL_WATCH)
      .execute({ url: PR_URL, mode: "notify" }, { sessionID: SESSION });
    await clock.advance(0);
    assert.equal(spawner.processes.length, 1);

    // Rebinding to a session in another worktree is deliberate: the old
    // listener stops and this instance no longer monitors the pull request.
    await harnessA.tools
      .get(TOOL_WATCH)
      .execute(
        { url: PR_URL, mode: "follow-through" },
        { sessionID: OTHER_SESSION },
      );
    assert.equal(spawner.processes[0].killed, true);
    assert.equal(spawner.processes.length, 1);

    const rebound = storedWatch(storage);
    assert.equal(rebound.locationDirectory, OTHER_WORKTREE);
    assert.equal(rebound.sessionID, OTHER_SESSION);
    assert.equal(rebound.mode, "follow-through");
    assert.equal(rebound.initialized, false);

    const harnessB = createHarness({
      directory: OTHER_WORKTREE,
      storage,
      sessions: { [OTHER_SESSION]: { directory: OTHER_WORKTREE } },
    });
    const cleanupB = await setupFor(harnessB, {
      clock,
      spawn: spawner.spawn,
      exec: exec.exec,
    });
    await clock.advance(0);

    assert.equal(spawner.processes.length, 2);
    assert.equal(spawner.processes[1].options.cwd, OTHER_WORKTREE);
    assert.equal(storedWatch(storage).initialized, true);
    assert.equal(harnessB.calls.synthetics.length, 0);

    await cleanupA();
    await cleanupB();
  });

  test("does not reuse another session when the bound session disappears", async () => {
    const storage = new Map();
    const record = {
      ...createWatchRecord({
        prURL: PR_URL,
        sessionID: "ses_missing",
        locationDirectory: WORKTREE,
        mode: "notify",
        now: 10,
      }),
      initialized: true,
      headSHA: HEAD_ONE,
    };
    storage.set(watchKey(), record);

    const fixture = watchHarness(prView(), { storage });
    const cleanup = await setupFor(fixture.harness, fixture.dependencies);
    await fixture.clock.advance(0);

    const updated = storedWatch(storage);
    assert.equal(updated.active, true);
    assert.equal(updated.inactiveReason, undefined);
    assert.equal(fixture.spawner.processes[0].killed, false);
    assert.equal(fixture.exec.calls.length, 0);
    assert.deepEqual(fixture.harness.calls.sessionGets, ["ses_missing"]);
    assert.deepEqual(fixture.harness.calls.synthetics, []);

    // A later retry still targets only the missing session; the runtime never
    // substitutes the other session available in this harness.
    await fixture.clock.advance(DEFAULT_OPTIONS.pollMs);
    assert.deepEqual(fixture.harness.calls.sessionGets, [
      "ses_missing",
      "ses_missing",
    ]);
    assert.equal(fixture.exec.calls.length, 0);

    await cleanup();
  });
});

describe("listener supervision", () => {
  // Verify the runtime replaces a long-lived stream before GitHub expires its
  // subscription, without waiting for a failed process or creating a duplicate.
  test("renews a listener before the subscription expires", async () => {
    const fixture = watchHarness(prView(), {
      runtimeOptions: {
        ...DEFAULT_OPTIONS,
        pollMs: 100,
        listenerMaxAgeMs: 250,
      },
    });
    const cleanup = await setupFor(fixture.harness, fixture.dependencies);

    await fixture.harness.tools
      .get(TOOL_WATCH)
      .execute({ url: PR_URL, mode: "notify" }, { sessionID: SESSION });
    await fixture.clock.advance(0);
    assert.equal(fixture.spawner.processes.length, 1);

    await fixture.clock.advance(200);
    assert.equal(fixture.spawner.processes.length, 1);

    await fixture.clock.advance(100);
    assert.equal(fixture.spawner.processes.length, 2);
    assert.equal(fixture.spawner.processes[0].killed, true);
    assert.equal(fixture.spawner.processes[1].killed, false);

    await cleanup();
  });

  test("restarts a failed listener with bounded exponential backoff", async () => {
    const fixture = watchHarness(prView());
    const cleanup = await setupFor(fixture.harness, fixture.dependencies);

    await fixture.harness.tools
      .get(TOOL_WATCH)
      .execute({ url: PR_URL, mode: "notify" }, { sessionID: SESSION });
    await fixture.clock.advance(0);
    assert.equal(fixture.spawner.processes.length, 1);

    // First failure waits the minimum restart delay.
    fixture.spawner.processes[0].emitExit(1);
    await fixture.clock.advance(DEFAULT_OPTIONS.restartMinMs - 1);
    assert.equal(fixture.spawner.processes.length, 1);
    await fixture.clock.advance(1);
    assert.equal(fixture.spawner.processes.length, 2);

    // Repeated failures double the delay until the configured maximum.
    fixture.spawner.processes[1].emitExit(1);
    await fixture.clock.advance(DEFAULT_OPTIONS.restartMinMs * 2 - 1);
    assert.equal(fixture.spawner.processes.length, 2);
    await fixture.clock.advance(1);
    assert.equal(fixture.spawner.processes.length, 3);

    fixture.spawner.processes[2].emitExit(1);
    await fixture.clock.advance(DEFAULT_OPTIONS.restartMaxMs);
    assert.equal(fixture.spawner.processes.length, 4);

    // A delivered event proves the listener works and resets the backoff.
    fixture.spawner.processes[3].emitStdout(reviewEventLine());
    await fixture.clock.advance(DEFAULT_OPTIONS.debounceMs);
    fixture.spawner.processes[3].emitExit(1);
    await fixture.clock.advance(DEFAULT_OPTIONS.restartMinMs);
    assert.equal(fixture.spawner.processes.length, 5);

    await cleanup();
  });

  test("cleanup kills listeners and clears every pending timer", async () => {
    const fixture = watchHarness(prView());
    const cleanup = await setupFor(fixture.harness, fixture.dependencies);

    await fixture.harness.tools
      .get(TOOL_WATCH)
      .execute({ url: PR_URL, mode: "notify" }, { sessionID: SESSION });
    await fixture.clock.advance(0);
    const listener = fixture.spawner.processes[0];
    const viewCall = fixture.exec.calls.find((call) => call.args[1] === "view");
    assert.ok(viewCall);

    await cleanup();
    assert.equal(listener.killed, true);
    assert.equal(viewCall.options.signal.aborted, true);
    assert.equal(fixture.clock.pendingCount(), 0);

    listener.emitExit(1);
    await fixture.clock.advance(DEFAULT_OPTIONS.restartMaxMs * 3);
    assert.equal(fixture.spawner.processes.length, 1);
  });

  test("treats malformed and unknown events as no wakeup and valid events as one", async () => {
    const fixture = watchHarness(prView());
    const cleanup = await setupFor(fixture.harness, fixture.dependencies);

    await fixture.harness.tools
      .get(TOOL_WATCH)
      .execute({ url: PR_URL, mode: "notify" }, { sessionID: SESSION });
    await fixture.clock.advance(0);
    const baselineViews = fixture.exec.calls.length;

    fixture.spawner.processes[0].emitStdout("this is not json\n");
    fixture.spawner.processes[0].emitStdout(
      `${JSON.stringify({ type: "com.example.unknown.v1" })}\n`,
    );
    await fixture.clock.advance(DEFAULT_OPTIONS.debounceMs);
    assert.equal(fixture.exec.calls.length, baselineViews);

    fixture.spawner.processes[0].emitStdout(
      reviewEventLine(LISTENER_EVENTS[2]),
    );
    await fixture.clock.advance(DEFAULT_OPTIONS.debounceMs);
    assert.equal(fixture.exec.calls.length, baselineViews + 1);

    await cleanup();
  });
});

describe("invalid input", () => {
  test("rejects invalid URLs and sessions before creating a watch or pull request", async () => {
    const fixture = watchHarness(prView());
    const cleanup = await setupFor(fixture.harness, fixture.dependencies);

    await assert.rejects(
      fixture.harness.tools
        .get(TOOL_WATCH)
        .execute(
          { url: "https://example.test/acme/widgets/pull/42", mode: "notify" },
          { sessionID: SESSION },
        ),
      /pull request URL/,
    );
    await assert.rejects(
      fixture.harness.tools
        .get(TOOL_WATCH)
        .execute({ url: PR_URL, mode: "notify" }, { sessionID: "ses_missing" }),
      /session is unavailable/,
    );

    assert.equal(fixture.harness.storage.size, 0);
    assert.equal(fixture.spawner.processes.length, 0);
    assert.equal(fixture.exec.calls.length, 0);

    await cleanup();
  });

  test("rejects unknown watch modes and failed gh create output", async () => {
    const fixture = watchHarness(prView());
    const cleanup = await setupFor(fixture.harness, fixture.dependencies);

    await assert.rejects(
      fixture.harness.tools
        .get(TOOL_WATCH)
        .execute({ url: PR_URL, mode: "eventually" }, { sessionID: SESSION }),
      /mode/,
    );

    await cleanup();
  });

  test("fails safely when gh create returns no URL or exits non-zero", async () => {
    const clock = createClock();
    const spawner = createSpawner();
    const exec = createExec((call) => {
      if (call.args[1] === "create" && call.args.includes("--title")) {
        if (call.args.includes("missing-url")) {
          return { stdout: "no pull request here\n", stderr: "" };
        }
        throw Object.assign(new Error("gh failed"), { code: 1 });
      }
      throw new Error("unexpected gh invocation");
    });
    const harness = createHarness({});
    const cleanup = await setupFor(harness, {
      clock,
      spawn: spawner.spawn,
      exec: exec.exec,
    });

    await assert.rejects(
      harness.tools
        .get(TOOL_CREATE)
        .execute(
          { title: "missing-url", mode: "notify" },
          { sessionID: SESSION },
        ),
      /did not return a pull request URL/,
    );
    await assert.rejects(
      harness.tools
        .get(TOOL_CREATE)
        .execute({ title: "fails", mode: "notify" }, { sessionID: SESSION }),
      /gh pr create failed/,
    );

    assert.equal(harness.storage.size, 0);
    assert.equal(spawner.processes.length, 0);

    await cleanup();
  });
});
