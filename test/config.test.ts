import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ConfigError, parseConfig } from "../src/config.js";

describe("config", () => {
  it("parses the example file", () => {
    const text = readFileSync(".github/botfault.yml", "utf8");
    const config = parseConfig(text);
    expect(config.version).toBe(1);
    expect(config.classify.mode).toBe("rules");
    expect(config.detect.authors).toContain("copilot-swe-agent[bot]");
    expect(config.classify.customRules.map((rule) => rule.id)).toContain("our-docker-registry-timeout");
    expect(config.labels.prefix).toBe("agent-fail/");
    expect(config.handback.mentions.copilot).toBe("@copilot");
  });

  it("uses built-in defaults when the file is missing", () => {
    const config = parseConfig(null);
    expect(config.classify.mode).toBe("rules");
    expect(config.policies.length).toBeGreaterThan(0);
    expect(config.budget.max_actions_per_day).toBe(50);
  });

  it("rejects a bad version", () => {
    expect(() => parseConfig("version: 2\n")).toThrow(ConfigError);
  });

  it("rejects an invalid custom regex", () => {
    expect(() =>
      parseConfig(`
version: 1
classify:
  custom_rules:
    - id: bad
      match: "/[/"
      cause: infra
`),
    ).toThrow(ConfigError);
  });
});
