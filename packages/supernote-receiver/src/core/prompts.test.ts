import { describe, expect, test } from "bun:test";
import {
  Harness,
  buildInstructions,
  buildRequestPrompt,
  buildReviewDecisionPrompt,
  type BridgeReview,
} from "./index";

const API_BASE = "https://supernote-bridge-teeny.williscloud.org";
const IDENTITY = "opencode:session:ses_0123456789abcdef";
const REVIEW: BridgeReview = {
  id: "rev_0123456789abcdef",
  title: "Q4 planning notes",
  file_path: "/INBOX/Agent/q4-planning.epub",
  file_id: "file_0123456789abcdef",
  version: 2,
  origin: IDENTITY,
  notes: "reader notes",
  status: "changes_requested",
  decision_note: "Please add the budget table.",
};

describe("OpenCode prompt wording", () => {
  test("instructions name the supernote-agent skill instead of a repository path", () => {
    // The OpenCode harness loads skills with its skill tool, so the prompt must
    // point at the skill name and never at a file path inside this repository.
    const instructions = buildInstructions(Harness.OpenCode, API_BASE);
    expect(instructions).toContain(
      "Read and follow the `supernote-agent` skill (load it with the skill tool).",
    );
    expect(instructions).toContain(`The bridge API is at ${API_BASE}`);
    expect(instructions).not.toContain("home-modules/skills");
    expect(instructions).not.toContain("repository skill");
  });

  test("page requests use session identity, this session and OpenCode safety rules", () => {
    // A page request must say "session identity" where Amp says "thread URL",
    // refer to "this session" and cite OpenCode's safety rules.
    const prompt = buildRequestPrompt(
      Harness.OpenCode,
      API_BASE,
      { id: "req_0123456789abcdef", scope: "page" },
      IDENTITY,
    );
    expect(prompt).toContain(
      `Your session identity is ${JSON.stringify(IDENTITY)}.`,
    );
    expect(prompt).toContain(
      "Read and follow the `supernote-agent` skill (load it with the skill tool) before starting.",
    );
    expect(prompt).toContain("this session's identity as `origin`");
    expect(prompt).toContain("OpenCode's safety rules");
    expect(prompt).toContain("Read the page or notebook");
    expect(prompt).not.toContain("thread URL");
    expect(prompt).not.toContain("this thread");
    expect(prompt).not.toContain("Amp's safety rules");
    expect(prompt).not.toContain("home-modules/skills");
  });

  test("wiki requests load the wiki-steward skill and keep the review rule", () => {
    // The wiki prompt names the wiki-steward skill, still points at the
    // supernote-agent skill for uploads, and never mentions a device page.
    const prompt = buildRequestPrompt(
      Harness.OpenCode,
      API_BASE,
      { id: "req_wiki0123456789abcdef", scope: "wiki" },
      IDENTITY,
    );
    expect(prompt).toContain(
      "Read and follow the `wiki-steward` skill (load it with the skill tool) before starting.",
    );
    expect(prompt).toContain(
      "follow the `supernote-agent` skill (load it with the skill tool) to upload one EPUB",
    );
    expect(prompt).not.toContain("Read the page or notebook");
    expect(prompt).not.toContain("Upload the result as an EPUB");
    expect(prompt).not.toContain("home-modules/skills");
  });

  test("changes requested names the skill and the session identity", () => {
    // A changes_requested decision tells OpenCode to follow the skill and to
    // register the next version with the session identity as origin.
    const prompt = buildReviewDecisionPrompt(
      Harness.OpenCode,
      REVIEW,
      IDENTITY,
    );
    expect(prompt).toContain(
      "Follow the `supernote-agent` skill (load it with the skill tool).",
    );
    expect(prompt).toContain(
      `using your session identity ${JSON.stringify(IDENTITY)} as \`origin\``,
    );
    expect(prompt).toContain("version 3");
    expect(prompt).toContain(JSON.stringify(REVIEW.id));
    expect(prompt).toContain("Please add the budget table.");
    expect(prompt).not.toContain("thread URL");
    expect(prompt).not.toContain("home-modules/skills");
  });

  test("approved wraps up this session while pending decisions produce nothing", () => {
    // Approval closes the session with a summary; any other review status has
    // no prompt at all.
    const approved = buildReviewDecisionPrompt(
      Harness.OpenCode,
      { ...REVIEW, status: "approved", decision_note: undefined },
      IDENTITY,
    );
    expect(approved).toContain("Wrap up this session");
    expect(approved).not.toContain("this thread");
    expect(
      buildReviewDecisionPrompt(
        Harness.OpenCode,
        { ...REVIEW, status: "pending" },
        IDENTITY,
      ),
    ).toBeNull();
    expect(buildReviewDecisionPrompt(Harness.Amp, REVIEW, IDENTITY)).toContain(
      "Follow `home-modules/skills/supernote-agent/SKILL.md`.",
    );
    expect(
      buildReviewDecisionPrompt(
        Harness.Amp,
        { ...REVIEW, status: "approved", decision_note: undefined },
        IDENTITY,
      ),
    ).toContain("Wrap up this thread");
  });
});
