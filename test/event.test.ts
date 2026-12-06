import { describe, expect, it } from "vitest";
import { normalizeEvent } from "../src/event.js";

describe("events", () => {
  it("accepts a failed workflow run", () => {
    const event = normalizeEvent("workflow_run", {
      action: "completed",
      workflow_run: {
        id: 123,
        name: "CI",
        head_sha: "abc",
        conclusion: "failure",
        pull_requests: [{ number: 4 }],
      },
    });
    expect(event.kind).toBe("ci_failed");
    expect(event.prNumbers).toEqual([4]);
    expect(event.runId).toBe(123);
  });

  it("ignores a green workflow run", () => {
    const event = normalizeEvent("workflow_run", {
      action: "completed",
      workflow_run: { id: 1, conclusion: "success", head_sha: "abc", pull_requests: [] },
    });
    expect(event.kind).toBe("ignore");
  });

  it("accepts a closed unmerged pull request", () => {
    const event = normalizeEvent("pull_request", {
      action: "closed",
      pull_request: { number: 9, merged: false, head: { sha: "abc" } },
    });
    expect(event.kind).toBe("pr_closed");
    expect(event.prNumbers).toEqual([9]);
  });

  it("ignores a merged pull request", () => {
    const event = normalizeEvent("pull_request", {
      action: "closed",
      pull_request: { number: 9, merged: true, head: { sha: "abc" } },
    });
    expect(event.kind).toBe("ignore");
  });
});
