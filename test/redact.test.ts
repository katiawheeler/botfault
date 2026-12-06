import { describe, expect, it } from "vitest";
import { mentionedTestFiles, parseJobLog } from "../src/logs.js";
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
    const quoted = '{"token":"opaque-credential-value"}';
    const cleaned = redactText(`${basic}\n${quoted}`);
    expect(cleaned).not.toContain("dXNlcjpwYXNz");
    expect(cleaned).not.toContain("opaque-credential-value");
    expect(redactText(quoted)).not.toContain("opaque-credential-value");
  });

  it("keeps diagnostics that follow an authorization header", () => {
    const cleaned = redactText("Authorization: Bearer opaque-value; request failed: ECONNRESET");
    expect(cleaned).not.toContain("opaque-value");
    expect(cleaned).toContain("ECONNRESET");
  });

  it("keeps text after unterminated OSC prefixes", () => {
    const esc = "\u001b";
    expect(stripAnsi(`${esc}]${esc}]${esc}]keep`)).toBe(`${esc}]${esc}]${esc}]keep`);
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

  it("drops a partial row at the log tail boundary", () => {
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz123456";
    const raw = `${"a".repeat(2_000_000 - 4)}${secret}\nerror: boom`;
    const lines = parseJobLog("unit", raw);
    expect(JSON.stringify(lines)).not.toContain("ghp_");
    expect(JSON.stringify(lines)).not.toContain(secret.slice(-12));
    expect(lines[0]?.text).toContain("boom");
    expect(lines[0]?.line).toBe(2);
  });

  it("finds test filenames without scanning a long line repeatedly", () => {
    const started = Date.now();
    const names = mentionedTestFiles([
      {
        job: "unit",
        step: "log",
        line: 1,
        text: `${"a".repeat(32_000)} FAIL src/auth.test.ts tests/test_widget.py tests/widget_test.py pkg/foo_test.go`,
      },
    ]);
    expect(Date.now() - started).toBeLessThan(1000);
    expect([...names].sort()).toEqual([
      "pkg/foo_test.go",
      "src/auth.test.ts",
      "tests/test_widget.py",
      "tests/widget_test.py",
    ]);
  });

  it("keeps a missing-secret sentence readable", () => {
    const lines = parseJobLog("setup", "Error: secret is not available to this workflow");
    expect(lines[0]?.text).toContain("secret is not available");
  });
});
