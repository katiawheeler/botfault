import { describe, expect, it } from "vitest";
import { parseJobLog } from "../src/logs.js";
import { redactText, stripAnsi } from "../src/redact.js";

describe("log cleanup", () => {
  it("strips ANSI color codes", () => {
    expect(stripAnsi("\u001B[31merror\u001B[0m")).toBe("error");
  });

  it("redacts common token shapes", () => {
    const raw = [
      "token=ghp_abcdefghijklmnopqrstuvwxyz123456",
      "Authorization: Bearer github_pat_11AAAAAAA0BBBBBBBBBBBBBBBB",
      "api_key: sk-ant-api03-secretvalue123456",
      "AWS AKIAIOSFODNN7EXAMPLE",
    ].join("\n");
    const cleaned = redactText(raw);
    expect(cleaned).not.toContain("ghp_");
    expect(cleaned).not.toContain("github_pat_");
    expect(cleaned).not.toContain("sk-ant-");
    expect(cleaned).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(cleaned).toContain("[REDACTED]");
  });

  it("keeps a missing-secret sentence readable", () => {
    const lines = parseJobLog("setup", "Error: secret is not available to this workflow");
    expect(lines[0]?.text).toContain("secret is not available");
  });
});
