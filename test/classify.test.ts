import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { builtinRules, classify } from "../src/rules.js";
import { fixture, jobLog, ruleContext } from "./helpers.js";

describe("builtin rules", () => {
  it("ships about 15 to 20 rules", () => {
    expect(builtinRules.length).toBeGreaterThanOrEqual(15);
    expect(builtinRules.length).toBeLessThanOrEqual(20);
  });

  it.each([
    {
      name: "duplicate close",
      event: "pr_closed" as const,
      comments: [{ login: "katia", type: "User", body: "Duplicate of #12" }],
      cause: "duplicate",
      id: "closed-duplicate",
    },
    {
      name: "stale close",
      event: "pr_closed" as const,
      comments: [{ login: "stale[bot]", type: "Bot", body: "Closing this pull request because it has been inactive." }],
      cause: "abandoned",
      id: "closed-abandoned-stale",
    },
    {
      name: "review rejection",
      event: "pr_closed" as const,
      reviews: [{ login: "katia", type: "User", state: "CHANGES_REQUESTED", body: "Please take a different approach." }],
      cause: "review_rejected",
      id: "closed-review-rejected",
    },
    {
      name: "large close",
      event: "pr_closed" as const,
      changedPaths: Array.from({ length: 40 }, (_, index) => `src/f${index}.ts`),
      cause: "scope_rejected",
      id: "closed-scope",
    },
    {
      name: "quiet close",
      event: "pr_closed" as const,
      cause: "abandoned",
      id: "closed-abandoned-quiet",
    },
    {
      name: "same sha already passed",
      event: "ci_failed" as const,
      priorSuccess: true,
      log: "error: the helper failed once",
      cause: "flaky",
      id: "flake-rerun-green",
    },
    {
      name: "known flake signature",
      event: "ci_failed" as const,
      log: "src/slow.test.ts was marked as flaky",
      cause: "flaky",
      id: "flake-known-signature",
    },
    {
      name: "runner oom",
      event: "ci_failed" as const,
      log: fixture("runner-oom.log"),
      cause: "infra",
      id: "infra-runner",
    },
    {
      name: "registry reset",
      event: "ci_failed" as const,
      log: fixture("npm-econnreset.log"),
      cause: "infra",
      id: "infra-network",
    },
    {
      name: "workflow approval",
      event: "ci_failed" as const,
      log: "This workflow is awaiting approval from a maintainer.",
      cause: "setup",
      id: "setup-approval",
    },
    {
      name: "missing secret",
      event: "ci_failed" as const,
      log: "Error: secret is not available to this workflow",
      cause: "setup",
      id: "setup-secret",
    },
    {
      name: "missing node",
      event: "ci_failed" as const,
      log: "bash: node: command not found",
      cause: "setup",
      id: "setup-missing-tool",
    },
    {
      name: "missing npm script",
      event: "ci_failed" as const,
      log: fixture("npm-missing-script.log"),
      cause: "missing_context",
      id: "ctx-missing-script",
    },
    {
      name: "jest flags on vitest",
      event: "ci_failed" as const,
      log: fixture("vitest-unknown-option.log"),
      cause: "missing_context",
      id: "ctx-wrong-runner",
    },
    {
      name: "eslint config",
      event: "ci_failed" as const,
      log: fixture("eslint-config.log"),
      cause: "missing_context",
      id: "ctx-lint-config",
    },
    {
      name: "generated files",
      event: "ci_failed" as const,
      log: "generated files are out of date",
      cause: "missing_context",
      id: "ctx-generated",
    },
    {
      name: "dependency resolution",
      event: "ci_failed" as const,
      log: "npm ERR! code ERESOLVE\nCould not resolve dependency",
      cause: "dependency",
      id: "dep-resolve",
    },
    {
      name: "module missing after lockfile edit",
      event: "ci_failed" as const,
      log: fixture("missing-module.log"),
      changedPaths: ["package.json", "package-lock.json"],
      cause: "dependency",
      id: "dep-module-lockfile",
    },
    {
      name: "compile error",
      event: "ci_failed" as const,
      log: "src/app.ts(3,1): error TS2322: Type 'string' is not assignable to type 'number'.",
      cause: "code_bug",
      id: "code-compile",
    },
    {
      name: "assertion",
      event: "ci_failed" as const,
      log: fixture("jest-assertion.log"),
      cause: "code_bug",
      id: "code-assertion",
    },
  ])("$name -> $cause", (row) => {
    const hit = classify(
      ruleContext({
        event: row.event,
        lines: row.log ? jobLog("unit", row.log) : [],
        changedPaths: row.changedPaths ?? [],
        comments: row.comments ?? [],
        reviews: row.reviews ?? [],
        priorSuccess: row.priorSuccess ?? false,
      }),
      [],
    );
    expect(hit.cause).toBe(row.cause);
    expect(hit.id).toBe(row.id);
  });

  it("does not call a real test failure flaky", () => {
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        lines: jobLog("unit", fixture("jest-assertion.log")),
        changedPaths: ["src/auth.test.ts"],
      }),
      [],
    );
    expect(hit.cause).toBe("code_bug");
  });

  it("downgrades a flake signal when the failing test changed", () => {
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        priorSuccess: true,
        lines: jobLog("unit", "FAIL src/auth.test.ts\nerror: timeout"),
        changedPaths: ["src/auth.test.ts"],
      }),
      [],
    );
    expect(hit.cause).toBe("unknown");
    expect(hit.id).toBe("guard-flake-changed-test");
  });

  it.each([
    ["FAIL ./src/auth.test.ts", "src/auth.test.ts"],
    ["FAIL .github/scripts/check.test.ts", ".github/scripts/check.test.ts"],
    ["FAIL /home/runner/work/repo/src/auth.test.ts", "src/auth.test.ts"],
    ["FAILED test_widget.py::test_value", "test_widget.py"],
  ])("downgrades a flake when the log names %s", (log, changedPath) => {
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        priorSuccess: true,
        lines: jobLog("unit", log),
        changedPaths: [changedPath],
      }),
      [],
    );
    expect(hit.cause).toBe("unknown");
    expect(hit.id).toBe("guard-flake-changed-test");
  });

  it("keeps an in-job retry flaky when that test file was not edited", () => {
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        lines: jobLog("unit", fixture("flake-retry.log")),
        changedPaths: ["README.md"],
      }),
      [],
    );
    expect(hit.cause).toBe("flaky");
    expect(hit.id).toBe("flake-rerun-green");
  });

  it("treats a gateway status inside an assertion as a code bug", () => {
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        lines: jobLog("unit", "AssertionError: Expected 200 received 502 Bad Gateway"),
      }),
      [],
    );
    expect(hit.cause).toBe("code_bug");
  });

  it("does not let an assertion in one job hide a network error in the next", () => {
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        lines: [
          ...jobLog("unit", "AssertionError: expected 1"),
          ...jobLog("install", "npm ERR! network request failed, reason: ECONNRESET"),
        ],
      }),
      [],
    );
    expect(hit.cause).toBe("infra");
    expect(hit.subcause).toBe("connection");
  });

  it("downgrades a flake when the changed test name was outside the excerpt", () => {
    const filler = Array.from({ length: 40 }, (_, index) => `ordinary line ${index}`).join("\n");
    const raw = `RUN src/auth.test.ts\n${filler}\nmarked as flaky: auth suite`;
    const parsed = jobLog("unit", raw);
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        lines: parsed.filter((line) => line.text.includes("flaky")),
        testFiles: ["src/auth.test.ts"],
        changedPaths: ["src/auth.test.ts"],
      }),
      [],
    );
    expect(hit.cause).toBe("unknown");
    expect(hit.id).toBe("guard-flake-changed-test");
  });

  it("treats a gateway line after an assertion as a code bug", () => {
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        lines: jobLog("unit", "AssertionError: expected status\nReceived: \"502 Bad Gateway\""),
      }),
      [],
    );
    expect(hit.cause).toBe("code_bug");
  });

  it.each([
    ["src/a.test.ts", "/home/runner/work/repo/src/a.test.ts"],
    ["/home/runner/work/repo/src/a.test.ts", "src/a.test.ts"],
    [String.raw`C:\work\repo\src\a.test.ts`, "src/a.test.ts"],
  ])("accepts a flake when failure %s matches retry %s", (failed, retried) => {
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        lines: jobLog("unit", `FAIL ${failed}\n${retried} passed on retry`),
        changedPaths: ["src/app.ts"],
      }),
      [],
    );
    expect(hit.cause).toBe("flaky");
    expect(hit.id).toBe("flake-rerun-green");
  });

  it.each([
    ["src/a.test.ts", "a.test.ts"],
    ["src/a.test.ts\nFAIL a.test.ts", "/home/runner/work/repo/src/a.test.ts"],
    [String.raw`C:\work\repo\src\a.test.ts`, String.raw`D:\work\repo\src\a.test.ts`],
  ])("keeps a failure unresolved when %s does not identify the same files as retry %s", (failed, retried) => {
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        lines: jobLog("unit", `FAIL ${failed}\n${retried} passed on retry`),
      }),
      [],
    );
    expect(hit.id).toBe("code-assertion");
  });

  it("keeps an unrelated failure unresolved when another file is retried by absolute path", () => {
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        lines: jobLog(
          "unit",
          "FAIL src/a.test.ts\nFAIL src/b.test.ts\n/home/runner/work/repo/src/a.test.ts passed on retry",
        ),
        changedPaths: ["src/app.ts"],
      }),
      [],
    );
    expect(hit.cause).toBe("code_bug");
    expect(hit.id).toBe("code-assertion");
  });

  it("accepts a flake when every failed file has a successful retry", () => {
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        lines: jobLog(
          "unit",
          "FAIL src/a.test.ts\nFAIL src/b.test.ts\nsrc/a.test.ts passed on retry\nsrc/b.test.ts passed on retry",
        ),
        changedPaths: ["src/app.ts"],
      }),
      [],
    );
    expect(hit.cause).toBe("flaky");
    expect(hit.id).toBe("flake-rerun-green");
  });

  it("rejects a flake when a file fails again after its retry", () => {
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        lines: jobLog(
          "unit",
          "FAIL src/a.test.ts\nsrc/a.test.ts passed on retry\nsrc/b.test.ts passed on retry\nFAIL src/b.test.ts",
        ),
        changedPaths: ["src/app.ts"],
      }),
      [],
    );
    expect(hit.cause).not.toBe("flaky");
  });

  it("does not let a retry in one job clear a failure in another", () => {
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        lines: [
          ...jobLog("linux", "FAIL src/a.test.ts\nsrc/a.test.ts passed on retry\nFAIL src/b.test.ts"),
          ...jobLog("windows", "src/b.test.ts passed on retry"),
        ],
        changedPaths: ["src/app.ts"],
      }),
      [],
    );
    expect(hit.cause).not.toBe("flaky");
  });

  it("rejects a flake when one failed file has no successful retry", () => {
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        lines: jobLog("unit", "FAIL src/a.test.ts\nFAIL src/b.test.ts\nsrc/a.test.ts passed on retry"),
        changedPaths: ["src/app.ts"],
      }),
      [],
    );
    expect(hit.cause).not.toBe("flaky");
  });

  it("does not call a job flaky when another test is still failing", () => {
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        lines: jobLog("unit", "FAIL src/a.test.ts\npassed on retry\nAssertionError in src/b.test.ts"),
        changedPaths: ["src/app.ts"],
      }),
      [],
    );
    expect(hit.cause).toBe("code_bug");
  });

  it("recognizes a python test that uses the _test.py suffix", () => {
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        priorSuccess: true,
        lines: jobLog("unit", "FAILED tests/widget_test.py::test_value"),
        changedPaths: ["tests/widget_test.py"],
      }),
      [],
    );
    expect(hit.cause).toBe("unknown");
    expect(hit.id).toBe("guard-flake-changed-test");
  });

  it("lets a custom rule match before the builtin list", () => {
    const config = parseConfig(`
version: 1
classify:
  custom_rules:
    - id: our-docker-registry-timeout
      match: "registry.internal.example: i/o timeout"
      cause: infra
`);
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        lines: jobLog(
          "build",
          "registry.internal.example: i/o timeout\nAssertionError: Expected true received false",
        ),
      }),
      config.classify.customRules,
    );
    expect(hit.id).toBe("our-docker-registry-timeout");
    expect(hit.cause).toBe("infra");
  });

  it("still refuses a custom flake label when the test file changed", () => {
    const config = parseConfig(`
version: 1
classify:
  custom_rules:
    - id: our-flake
      match: "marked as flaky"
      cause: flaky
      confidence: 0.99
`);
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        lines: jobLog("unit", "src/auth.test.ts marked as flaky"),
        changedPaths: ["src/auth.test.ts"],
      }),
      config.classify.customRules,
    );
    expect(hit.cause).toBe("unknown");
    expect(hit.id).toBe("guard-flake-changed-test");
  });

  it("returns unknown when nothing matches", () => {
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        lines: jobLog("unit", "Process completed with exit code 1"),
      }),
      [],
    );
    expect(hit.cause).toBe("unknown");
    expect(hit.id).toBe("unknown");
  });

  it("explains the vitest flag failure the way the sample record does", () => {
    const hit = classify(
      ruleContext({
        event: "ci_failed",
        lines: jobLog("unit", fixture("vitest-unknown-option.log")),
      }),
      [],
    );
    expect(hit.confidence).toBe(0.82);
    expect(hit.explanation).toBe(
      "Agent used Jest flags; this repo runs Vitest. Test command is not in AGENTS.md.",
    );
    expect(hit.suggestedRepoFix).toBe("Add the test command to AGENTS.md.");
    expect(hit.evidence[0]).toMatchObject({
      job: "unit",
      step: "Run tests",
      excerpt: "error: Unknown option --runInBand (vitest)",
    });
  });
});
