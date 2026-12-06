import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJobLog, type LogLine } from "../src/logs.js";
import type { RuleContext } from "../src/rules.js";

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

export function fixture(name: string): string {
  return readFileSync(join(fixturesDir, name), "utf8");
}

export function jobLog(job: string, text: string): LogLine[] {
  return parseJobLog(job, text);
}

export function ruleContext(partial: Partial<RuleContext> & Pick<RuleContext, "event">): RuleContext {
  return {
    lines: [],
    changedPaths: [],
    prTitle: "",
    prBody: "",
    comments: [],
    reviews: [],
    reviewComments: [],
    priorSuccess: false,
    checks: [],
    largeChangeFiles: 30,
    ...partial,
  };
}
