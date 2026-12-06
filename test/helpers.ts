import { readFileSync } from "node:fs";
import { parseJobLog, type LogLine } from "../src/logs.js";
import type { RuleContext } from "../src/rules.js";

export function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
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
