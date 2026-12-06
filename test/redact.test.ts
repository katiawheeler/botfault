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

  it("redacts basic credentials and quoted token fields", () => {
    const basic = "Authorization: Basic dXNlcjpwYXNz";
    const quoted = '{"token":"ghp_abcdefghijklmnopqrstuvwxyz123456"}';
    const cleaned = redactText(`${basic}\n${quoted}`);
    expect(cleaned).not.toContain("dXNlcjpwYXNz");
    expect(cleaned).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz123456");
  });

  it("keeps visible text when an OSC sequence ends", () => {
    const esc = "\u001b";
    const text = `${esc}]8;;https://example.test${esc}\\AssertionError${esc}]8;;${esc}\\`;
    expect(stripAnsi(text)).toBe("AssertionError");
  });

  it("redacts a token used as a log group name", () => {
    const lines = parseJobLog("unit", "##[group]Run ghp_abcdefghijklmnopqrstuvwxyz123456\nerror: boom");
    expect(JSON.stringify(lines)).not.toContain("ghp_");
    expect(lines[0]?.text).toContain("boom");
  });

  it("keeps a missing-secret sentence readable", () => {
    const lines = parseJobLog("setup", "Error: secret is not available to this workflow");
    expect(lines[0]?.text).toContain("secret is not available");
  });
});
