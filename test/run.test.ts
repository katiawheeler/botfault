import { describe, expect, it } from "vitest";
import { runBotfault } from "../src/run.js";
import { agentPull, FakeGitHub } from "./fake-github.js";
import { fixture } from "./helpers.js";

const NOW = new Date("2026-12-06T15:34:00Z");

function failedPayload(headSha = "9f2c1ab") {
  return {
    action: "completed",
    workflow_run: {
      id: 1234567890,
      name: "CI",
      head_sha: headSha,
      conclusion: "failure",
      pull_requests: [{ number: 412 }],
    },
  };
}

function prepare(log: string, pull = agentPull()): FakeGitHub {
  const github = new FakeGitHub();
  github.prs.set(pull.number, pull);
  github.jobs.set(1234567890, [
    {
      id: 7,
      name: "unit",
      conclusion: "failure",
      steps: [{ name: "Run tests", conclusion: "failure" }],
    },
  ]);
  github.logs.set(7, log);
  return github;
}

async function triage(github: FakeGitHub, options: Partial<Parameters<typeof runBotfault>[0]> = {}) {
  return runBotfault({
    eventName: "workflow_run",
    payload: failedPayload(),
    dryRun: false,
    configPath: ".github/botfault.yml",
    workflowFile: null,
    github,
    now: () => NOW,
    log: () => undefined,
    warn: () => undefined,
    ...options,
  });
}

describe("run", () => {
  it("finds the pull request from the head sha when workflow_run omits it", async () => {
    const github = prepare(fixture("npm-econnreset.log"));
    github.shaPulls.set("9f2c1ab", 412);
    const result = await runBotfault({
      eventName: "workflow_run",
      payload: {
        action: "completed",
        workflow_run: {
          id: 1234567890,
          name: "CI",
          head_sha: "9f2c1ab",
          conclusion: "failure",
          pull_requests: [],
        },
      },
      dryRun: true,
      configPath: ".github/botfault.yml",
      github,
      now: () => NOW,
      log: () => undefined,
    });
    expect(result.records[0]?.pr).toBe(412);
    expect(result.records[0]?.cause).toBe("infra");
    expect(github.reruns).toEqual([]);
  });

  it("exits without comments when the pull request is not from an agent", async () => {
    const github = prepare("error: boom", agentPull({ userLogin: "octocat", userType: "User", headRef: "feature/docs" }));
    const result = await triage(github);
    expect(result.records).toHaveLength(0);
    expect(github.reruns).toEqual([]);
    expect(github.comments.size).toBe(0);
    expect(result.outputs.agent).toBe("");
  });

  it("reruns an infra failure once and records it", async () => {
    const github = prepare(fixture("npm-econnreset.log"));
    const result = await triage(github);
    expect(result.records[0]).toMatchObject({
      schema: "botfault/v1",
      repo: "acme/api",
      pr: 412,
      head_sha: "9f2c1ab",
      cause: "infra",
      classifier: "rules",
      rule_id: "infra-network",
      action: { taken: "rerun_failed_jobs", dry_run: false },
      agent: { name: "copilot", detected_by: "author", task_hint: "issue-fix" },
      ts: "2026-12-06T15:34:00Z",
    });
    expect(github.reruns).toEqual([1234567890]);
    expect(github.labels[0]?.labels).toEqual(["agent-fail/infra"]);
    expect(result.errors).toEqual([]);
  });

  it("stores a rerun when the policy does not ask for a comment", async () => {
    const github = prepare(fixture("flake-retry.log"));
    const result = await triage(github);
    expect(result.records[0]?.cause).toBe("flaky");
    expect(github.reruns).toEqual([1234567890]);
    const body = github.comments.get(412)?.[0]?.body ?? "";
    expect(body).toContain("<!-- botfault:history");
    expect(body).toContain('"reruns":1');
  });

  it("does not rerun the same pull request a second time", async () => {
    const github = prepare(fixture("npm-econnreset.log"));
    await triage(github);
    github.reruns.length = 0;
    const again = await triage(github);
    expect(github.reruns).toEqual([]);
    expect(again.records[0]?.action.notes.join(" ")).toMatch(/cap|already rerun/i);
  });

  it("dry-run posts a comment and does not rerun, label, or mention the agent", async () => {
    const github = prepare(fixture("vitest-unknown-option.log"));
    const result = await triage(github, { dryRun: true });
    expect(github.reruns).toEqual([]);
    expect(github.labels).toEqual([]);
    const body = github.comments.get(412)?.[0]?.body ?? "";
    expect(body).toContain("[dry-run]");
    expect(body).toContain("missing_context");
    expect(body).not.toContain("@copilot");
    expect(result.records[0]?.action).toMatchObject({ taken: "comment_with_handback", dry_run: true });
  });

  it("hands the vitest flag failure back to Copilot", async () => {
    const github = prepare(fixture("vitest-unknown-option.log"));
    const result = await triage(github);
    const body = github.comments.get(412)?.[0]?.body ?? "";
    expect(body).toContain("@copilot CI failed on the last commit.");
    expect(body).toContain("Cause (botfault, rules, 0.82): wrong test runner flags.");
    expect(body).toContain('Evidence: "error: Unknown option --runInBand (vitest)" in job unit, step Run tests.');
    expect(body).toContain("Do: run tests with the repo's own command (see package.json scripts.test)");
    expect(body).toContain("Do not: edit CI config, skip or delete tests, change unrelated files.");
    expect(body).toContain("This is hand-back 1 of 2.");
    expect(github.reruns).toEqual([]);
    expect(result.records[0]?.suggested_repo_fix).toBe("Add the test command to AGENTS.md.");
    expect(result.records[0]?.llm_consulted).toBe(false);
  });

  it("refuses to rerun when the changed test file is part of the diff", async () => {
    const github = prepare("FAIL src/auth.test.ts\nerror: timeout");
    github.runs.set("9f2c1ab", [{ id: 99, name: "CI", headSha: "9f2c1ab", conclusion: "success" }]);
    github.prFiles.set(412, ["src/auth.test.ts"]);
    const result = await triage(github);
    expect(result.records[0]?.cause).toBe("unknown");
    expect(result.records[0]?.rule_id).toBe("guard-flake-changed-test");
    expect(github.reruns).toEqual([]);
    expect(result.records[0]?.action.taken).toBe("escalate");
  });

  it("does nothing mutable when the head commit has moved", async () => {
    const github = prepare(fixture("npm-econnreset.log"), agentPull({ headSha: "deadbeef" }));
    const result = await triage(github);
    expect(result.records[0]?.action.skipped_reason).toBe("head commit moved");
    expect(github.reruns).toEqual([]);
    expect(github.comments.size).toBe(0);
    expect(github.labels).toEqual([]);
  });

  it("labels a closed duplicate and does not rerun", async () => {
    const github = new FakeGitHub();
    github.prs.set(412, agentPull());
    github.comments.set(412, [
      { id: 1, userLogin: "katia", userType: "User", body: "Duplicate of #12" },
    ]);
    const result = await runBotfault({
      eventName: "pull_request",
      payload: {
        action: "closed",
        pull_request: { number: 412, merged: false, head: { sha: "9f2c1ab" } },
      },
      dryRun: false,
      configPath: ".github/botfault.yml",
      github,
      now: () => NOW,
      log: () => undefined,
    });
    expect(result.records[0]?.cause).toBe("duplicate");
    expect(result.records[0]?.event).toBe("pr_closed");
    expect(github.labels[0]?.labels).toEqual(["agent-fail/duplicate"]);
    expect(github.reruns).toEqual([]);
  });

  it("keeps the rule verdict when the model suggests something else", async () => {
    const github = prepare("Process completed with exit code 1");
    let called = false;
    const result = await triage(github, {
      configText: "version: 1\nclassify:\n  mode: rules+llm\n",
      env: { BOTFAULT_LLM_KEY: "test-key" },
      llmFetch: (async () => {
        called = true;
        return new Response(
          JSON.stringify({
            content: [{ type: "text", text: '{"cause":"code_bug","explanation":"Looks like a test failure."}' }],
          }),
        );
      }) as typeof fetch,
    });
    expect(called).toBe(true);
    expect(result.records[0]?.cause).toBe("unknown");
    expect(result.records[0]?.classifier).toBe("rules");
    expect(result.records[0]?.llm_suggestion?.cause).toBe("code_bug");
    expect(result.records[0]?.action.taken).toBe("escalate");
  });

  it("does not call the model for a deterministic infra label", async () => {
    const github = prepare(fixture("npm-econnreset.log"));
    let called = false;
    const result = await triage(github, {
      configText: "version: 1\nclassify:\n  mode: rules+llm\n",
      env: { BOTFAULT_LLM_KEY: "test-key" },
      llmFetch: (async () => {
        called = true;
        return new Response("no");
      }) as typeof fetch,
    });
    expect(called).toBe(false);
    expect(result.records[0]?.cause).toBe("infra");
    expect(result.records[0]?.llm_consulted).toBe(false);
  });

  it("redacts tokens before they reach the comment or the record", async () => {
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz123456";
    const github = prepare(`error: Unknown option --runInBand (vitest) token ${secret}`);
    const result = await triage(github);
    const blob = JSON.stringify(result.records[0]) + (github.comments.get(412)?.[0]?.body ?? "");
    expect(blob).not.toContain(secret);
    expect(blob).toContain("[REDACTED]");
  });

  it("reads sticky history written by the user token", async () => {
    const github = prepare(fixture("npm-econnreset.log"));
    github.viewerIdentity = { login: "katiawheeler", type: "User" };
    github.comments.set(412, [
      {
        id: 7,
        userLogin: "katiawheeler",
        userType: "User",
        body: '<!-- botfault:sticky -->\n<!-- botfault:history {"attempt":1,"reruns":1,"handbacks":0,"rerun_run_ids":[1234567890]} -->\n',
      },
    ]);
    const result = await triage(github);
    expect(github.reruns).toEqual([]);
    expect(result.records[0]?.history.reruns_used).toBe(1);
  });

  it("keeps the higher rerun count when an older user sticky is still present", async () => {
    const github = prepare(fixture("npm-econnreset.log"));
    github.viewerIdentity = { login: "katiawheeler", type: "User" };
    github.comments.set(412, [
      {
        id: 7,
        userLogin: "katiawheeler",
        userType: "User",
        body: '<!-- botfault:sticky -->\n<!-- botfault:history {"attempt":1,"reruns":0,"handbacks":0,"rerun_run_ids":[]} -->\n',
      },
      {
        id: 8,
        userLogin: "github-actions[bot]",
        userType: "Bot",
        body: '<!-- botfault:history {"attempt":2,"reruns":1,"handbacks":0,"rerun_run_ids":[1234567890]} -->\n<!-- botfault:sticky -->\n',
      },
    ]);
    const result = await triage(github);
    expect(github.reruns).toEqual([]);
    expect(result.records[0]?.history.reruns_used).toBe(1);
  });

  it("ignores a human sticky comment that the token did not write", async () => {
    const github = prepare(fixture("npm-econnreset.log"));
    github.viewerIdentity = { login: "katiawheeler", type: "User" };
    github.comments.set(412, [
      {
        id: 7,
        userLogin: "attacker",
        userType: "User",
        body: '<!-- botfault:sticky -->\n<!-- botfault:history {"attempt":1,"reruns":1,"handbacks":0,"rerun_run_ids":[1234567890]} -->\n',
      },
    ]);
    const result = await triage(github);
    expect(github.reruns).toEqual([1234567890]);
    expect(result.records[0]?.history.reruns_used).toBe(0);
  });

  it("does not write sentinel history when comment listing is incomplete", async () => {
    const github = prepare(fixture("npm-econnreset.log"));
    github.commentsComplete = false;
    await triage(github, { dryRun: true });
    expect(github.comments.get(412) ?? []).toEqual([]);
    expect(github.reruns).toEqual([]);
  });

  it("does not rerun a fork", async () => {
    const github = prepare(
      fixture("npm-econnreset.log"),
      agentPull({ headRepoFullName: "someone/fork" }),
    );
    const result = await triage(github);
    expect(github.reruns).toEqual([]);
    expect(result.records[0]?.action.notes.join(" ")).toMatch(/fork/i);
  });
});
