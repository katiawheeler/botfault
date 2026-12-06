import { describe, expect, it } from "vitest";
import { capLines, changedTouchesTests, mentionedTestFiles, parseJobLog } from "../src/logs.js";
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

  it("reads test paths with supported prefixes and pytest boundaries", () => {
    const names = (text: string) =>
      mentionedTestFiles([{ job: "unit", step: "log", line: 1, text }]).sort();
    expect(names("FAIL ./src/auth.test.ts")).toEqual(["src/auth.test.ts"]);
    expect(names("FAIL .github/scripts/check.test.ts")).toEqual([".github/scripts/check.test.ts"]);
    expect(names("FAIL /home/runner/work/repo/src/auth.test.ts")).toEqual([
      "/home/runner/work/repo/src/auth.test.ts",
    ]);
    expect(names(String.raw`FAIL C:\work\repo\src\auth.test.ts`)).toEqual([
      "C:/work/repo/src/auth.test.ts",
    ]);
    expect(names("see https://example.com/a.test.ts")).toEqual([]);
    expect(names("FAILED test_widget.py::test_value")).toEqual(["test_widget.py"]);
    expect(names("FAILED tests/test_a.py (helper.py:9)")).toEqual(["tests/test_a.py"]);
    expect(names("FAILED tests/test_widget.py: expected model.py")).toEqual(["tests/test_widget.py"]);
    expect(names("FAILED tests/test_foo.py.bak")).toEqual(["tests/test_foo.py"]);
    expect(names("FAILED mytest_widget.py")).toEqual([]);
    expect(names("x.test.ts/y.test.ts")).toEqual(["x.test.ts", "x.test.ts/y.test.ts"]);
    expect(names("foo.test.ts.backup")).toEqual(["foo.test.ts"]);
    expect(changedTouchesTests(["src/auth.test.ts"], names("FAIL ./src/auth.test.ts"))).toBe(true);
    expect(
      changedTouchesTests(["src/auth.test.ts"], names("FAIL /home/runner/work/repo/src/auth.test.ts")),
    ).toBe(true);
  });

  it("scans a long run of repeated markers once", () => {
    const text = `a${".test.a".repeat(20_000)}`;
    const started = Date.now();
    const names = mentionedTestFiles([{ job: "unit", step: "log", line: 1, text }]);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(names).toEqual([text]);
    const pytest = `${"test_a/".repeat(20_000)}test_a.py`;
    const startedPy = Date.now();
    const pyNames = mentionedTestFiles([{ job: "unit", step: "log", line: 1, text: pytest }]);
    expect(Date.now() - startedPy).toBeLessThan(1000);
    expect(pyNames).toEqual([pytest]);
  });

  it("scans many short marker-free runs before the excerpt is capped", () => {
    const parsed = parseJobLog("unit", `${"a ".repeat(100_000)}\nerror: boom`);
    const started = Date.now();
    const names = mentionedTestFiles(parsed);
    expect(Date.now() - started).toBeLessThan(1000);
    const excerpt = capLines(parsed, 4_000, 2);
    expect(names).toEqual([]);
    expect(excerpt.some((line) => line.text.includes("boom"))).toBe(true);
  });

  it("keeps a missing-secret sentence readable", () => {
    const lines = parseJobLog("setup", "Error: secret is not available to this workflow");
    expect(lines[0]?.text).toContain("secret is not available");
  });
});
