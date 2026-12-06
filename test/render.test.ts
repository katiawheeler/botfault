import { describe, expect, it } from "vitest";
import { handbackInstructions, renderHandback } from "../src/render.js";
import type { RuleHit } from "../src/rules.js";

const wrongRunner: RuleHit = {
  id: "ctx-wrong-runner",
  cause: "missing_context",
  subcause: "test_command_unknown",
  confidence: 0.82,
  explanation: "Agent used Jest flags; this repo runs Vitest. Test command is not in AGENTS.md.",
  suggestedRepoFix: "Add the test command to AGENTS.md.",
  evidence: [
    {
      job: "unit",
      step: "Run tests",
      excerpt: "Unknown option --runInBand",
      line: 214,
    },
  ],
};

describe("hand-back prompt", () => {
  it("matches the sample prompt", () => {
    const instructions = handbackInstructions(wrongRunner);
    const text = renderHandback({
      mention: "@copilot",
      phrase: "wrong test runner flags",
      confidence: 0.82,
      evidence: wrongRunner.evidence,
      ...instructions,
      index: 1,
      max: 2,
    });
    expect(text).toBe(
      [
        "@copilot CI failed on the last commit.",
        "Cause (botfault, rules, 0.82): wrong test runner flags.",
        'Evidence: "Unknown option --runInBand" in job unit, step Run tests.',
        "Do: run tests with the repo's own command (see package.json scripts.test), fix only the failing tests, push to this branch.",
        "Do not: edit CI config, skip or delete tests, change unrelated files.",
        "This is hand-back 1 of 2.",
      ].join("\n"),
    );
  });
});
