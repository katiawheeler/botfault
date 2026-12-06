import { describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.js";
import { planActions, selectPolicy } from "../src/policy.js";
import { CAUSES, emptyHistory, type Cause } from "../src/types.js";

const base = {
  history: emptyHistory(),
  runId: 10,
  fork: false,
  headMoved: false,
  budgetExceeded: false,
  defaultMaxReruns: 1,
  defaultMaxHandbacks: 2,
};

describe("policies", () => {
  it("has a policy for every cause at high confidence", () => {
    const policies = defaultConfig().policies;
    for (const cause of CAUSES) {
      expect(selectPolicy(policies, cause, 0.9), cause).not.toBeNull();
    }
  });

  it("requires high confidence before a flake is rerun", () => {
    const policies = defaultConfig().policies;
    expect(selectPolicy(policies, "flaky", 0.5)).toBeNull();
    expect(selectPolicy(policies, "flaky", 0.8)?.do).toEqual(["rerun_failed_jobs"]);
  });

  it("escalates when no policy matches", () => {
    const plan = planActions({ ...base, policy: null });
    expect(plan.taken).toBe("escalate");
  });

  it("stops reruns after the per-pull-request cap", () => {
    const policy = selectPolicy(defaultConfig().policies, "flaky", 0.9);
    const plan = planActions({
      ...base,
      policy,
      history: { attempt: 1, reruns: 1, handbacks: 0, rerun_run_ids: [9] },
    });
    expect(plan.actions).not.toContain("rerun_failed_jobs");
    expect(plan.actions).toContain("escalate");
  });

  it("does not rerun the same workflow run twice", () => {
    const policy = selectPolicy(defaultConfig().policies, "infra", 0.9);
    const plan = planActions({
      ...base,
      policy,
      history: { attempt: 1, reruns: 0, handbacks: 0, rerun_run_ids: [10] },
    });
    expect(plan.actions).not.toContain("rerun_failed_jobs");
    expect(plan.actions).toContain("comment");
  });

  it("replaces a hand-back with escalate after the cap", () => {
    const policy = selectPolicy(defaultConfig().policies, "code_bug" as Cause, 0.8);
    const plan = planActions({
      ...base,
      policy,
      history: { attempt: 2, reruns: 0, handbacks: 2, rerun_run_ids: [] },
    });
    expect(plan.actions).not.toContain("comment_with_handback");
    expect(plan.actions).toContain("escalate");
  });

  it("does not rerun fork pull requests", () => {
    const policy = selectPolicy(defaultConfig().policies, "infra", 0.9);
    const plan = planActions({ ...base, policy, fork: true });
    expect(plan.actions).not.toContain("rerun_failed_jobs");
  });

  it("skips every mutation when the head commit moved", () => {
    const policy = selectPolicy(defaultConfig().policies, "infra", 0.9);
    const plan = planActions({ ...base, policy, headMoved: true });
    expect(plan.taken).toBe("none");
    expect(plan.skippedReason).toBe("head commit moved");
  });
});
