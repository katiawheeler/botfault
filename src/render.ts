import { historyMarker } from "./history.js";
import { STICKY_MARKER } from "./people.js";
import type { RuleHit } from "./rules.js";
import { formatConfidence } from "./text.js";
import type { ActionName, BotfaultRecord, Cause, Evidence, History } from "./types.js";

export const LABEL_COLORS: Record<Cause, string> = {
  flaky: "fbca04",
  infra: "d93f0b",
  setup: "d93f0b",
  missing_context: "5319e7",
  dependency: "1d76db",
  code_bug: "b60205",
  scope_rejected: "cccccc",
  review_rejected: "cccccc",
  duplicate: "cfd3d7",
  abandoned: "cfd3d7",
  unknown: "ededed",
};

const DONT = "edit CI config, skip or delete tests, change unrelated files.";

export function causeLabel(prefix: string, cause: Cause): string {
  const normalized = prefix.endsWith("/") ? prefix : `${prefix}/`;
  return `${normalized}${cause}`;
}

export function mentionFor(agentName: string, mentions: Record<string, string>): string | null {
  const raw = mentions[agentName]?.trim() ?? "";
  if (!/^@[A-Za-z0-9][A-Za-z0-9-]*(\/[A-Za-z0-9][A-Za-z0-9-]*)?$/.test(raw)) return null;
  return raw;
}

export function causePhrase(hit: RuleHit): string {
  if (hit.id === "ctx-wrong-runner") return "wrong test runner flags";
  if (hit.subcause === "test_command_unknown") return "missing test script";
  if (hit.subcause === "lint_config_missing") return "lint config the agent did not follow";
  if (hit.subcause === "generated_files") return "generated files out of date";
  if (hit.cause === "dependency") return "dependency resolution failed";
  if (hit.subcause === "snapshot") return "snapshot mismatch";
  if (hit.cause === "code_bug") return "failing tests or compile errors";
  if (hit.cause === "missing_context") return "missing repository context";
  return hit.cause.replaceAll("_", " ");
}

export function handbackInstructions(hit: RuleHit): { doLine: string; dontLine: string } {
  if (hit.id === "ctx-wrong-runner" || hit.subcause === "test_command_unknown") {
    return {
      doLine:
        "run tests with the repo's own command (see package.json scripts.test), fix only the failing tests, push to this branch.",
      dontLine: DONT,
    };
  }
  if (hit.cause === "dependency") {
    return {
      doLine:
        "fix the dependency or lockfile error with the repo's package manager, commit the lockfile, and push to this branch.",
      dontLine: DONT,
    };
  }
  if (hit.subcause === "lint_config_missing") {
    return {
      doLine: "run this repo's lint command, fix only the reported files, and push to this branch.",
      dontLine: DONT,
    };
  }
  if (hit.subcause === "generated_files") {
    return {
      doLine: "regenerate the checked-in files with the repo's own command and push to this branch.",
      dontLine: DONT,
    };
  }
  if (hit.cause === "code_bug") {
    return {
      doLine: "fix the failing tests or compile errors in this change and push to this branch.",
      dontLine: DONT,
    };
  }
  return {
    doLine: "fix the failure shown in the evidence, change only what that failure requires, and push to this branch.",
    dontLine: DONT,
  };
}

export function evidenceSentence(evidence: readonly Evidence[]): string {
  if (evidence.length === 0) return "Evidence: no log excerpt was captured.";
  const parts = evidence.slice(0, 3).map((item) => {
    const quoted = neutralizeMentions(item.excerpt).replace(/"/g, "'");
    const job = neutralizeMentions(item.job);
    const step = neutralizeMentions(item.step);
    return `"${quoted}" in job ${job}, step ${step}`;
  });
  return `Evidence: ${parts.join("; ")}.`;
}

export function renderHandback(input: {
  mention: string | null;
  phrase: string;
  confidence: number;
  evidence: readonly Evidence[];
  doLine: string;
  dontLine: string;
  index: number;
  max: number;
}): string {
  const opener = input.mention
    ? `${input.mention} CI failed on the last commit.`
    : "CI failed on the last commit.";
  return [
    opener,
    `Cause (botfault, rules, ${formatConfidence(input.confidence)}): ${input.phrase}.`,
    evidenceSentence(input.evidence),
    `Do: ${input.doLine}`,
    `Do not: ${input.dontLine}`,
    `This is hand-back ${input.index} of ${input.max}.`,
  ].join("\n");
}

export function renderSticky(input: {
  history: History;
  dryRun: boolean;
  hit: RuleHit;
  agentName: string;
  detectedBy: string;
  planned: readonly ActionName[];
  notes: string[];
  mention: string | null;
  handbackIndex: number;
  handbackMax: number;
  reran: boolean;
  rerunMax: number;
  reviewers: string[];
  codeownersFound: boolean;
}): string {
  const stored = historyMarker(input.history);
  const body = input.dryRun ? renderDry(input) : renderLive(input);
  return `${STICKY_MARKER}\n${stored}\n\n${body}\n`;
}

export function renderSummary(record: BotfaultRecord): string {
  const evidence = record.evidence
    .map((item) => `- \`${neutralizeMentions(item.job)}\` / \`${neutralizeMentions(item.step)}\`: ${neutralizeMentions(item.excerpt)}`)
    .join("\n");
  const suggestion = record.llm_suggestion
    ? `\n\nModel suggestion (does not change the cause): ${record.llm_suggestion.cause}. ${record.llm_suggestion.explanation}`
    : "";
  return [
    "## botfault",
    "",
    "| Field | Value |",
    "| --- | --- |",
    `| Pull request | #${record.pr} |`,
    `| Agent | ${record.agent.name} (${record.agent.detected_by}) |`,
    `| Cause | ${record.cause} |`,
    `| Confidence | ${formatConfidence(record.confidence)} |`,
    `| Rule | ${record.rule_id ?? ""} |`,
    `| Action | ${record.action.taken} |`,
    `| Dry run | ${record.action.dry_run} |`,
    "",
    record.explanation,
    evidence ? `\n${evidence}` : "",
    record.action.skipped_reason ? `\nSkipped: ${record.action.skipped_reason}` : "",
    suggestion,
  ].join("\n");
}

function renderDry(input: Parameters<typeof renderSticky>[0]): string {
  const actions = input.planned.length > 0 ? input.planned.join(", ") : "nothing";
  const lines = [
    `[dry-run] botfault would ${actions} on this agent pull request.`,
    "",
    `Cause: \`${input.hit.cause}\` (rules, ${formatConfidence(input.hit.confidence)}${input.hit.id === "unknown" ? "" : `, ${input.hit.id}`})`,
    `Agent: ${input.agentName} (${input.detectedBy})`,
    input.hit.explanation,
    "",
    evidenceSentence(input.hit.evidence),
  ];
  if (input.planned.includes("comment_with_handback")) {
    lines.push(
      "",
      "Hand-back that would be posted:",
      "",
      renderHandback({
        mention: null,
        phrase: causePhrase(input.hit),
        confidence: input.hit.confidence,
        evidence: input.hit.evidence,
        ...handbackInstructions(input.hit),
        index: input.handbackIndex,
        max: input.handbackMax,
      }),
    );
  }
  if (input.notes.length > 0) lines.push("", ...input.notes);
  lines.push("", "No jobs were rerun, no labels were added, and no reviewers were requested.");
  return neutralizeMentions(lines.join("\n"));
}

function renderLive(input: Parameters<typeof renderSticky>[0]): string {
  if (input.planned.includes("comment_with_handback")) {
    return renderHandback({
      mention: input.mention,
      phrase: causePhrase(input.hit),
      confidence: input.hit.confidence,
      evidence: input.hit.evidence,
      ...handbackInstructions(input.hit),
      index: input.handbackIndex,
      max: input.handbackMax,
    });
  }
  const lines = [
    `botfault: ${input.hit.cause} (rules, ${formatConfidence(input.hit.confidence)}).`,
    "",
    input.hit.explanation,
    "",
    evidenceSentence(input.hit.evidence),
  ];
  if (input.planned.includes("escalate")) {
    lines[0] = `botfault: needs a human. Cause ${input.hit.cause} (rules, ${formatConfidence(input.hit.confidence)}).`;
    if (input.reviewers.length > 0) {
      lines.push("", `Reviewers requested from CODEOWNERS: ${input.reviewers.map((reviewer) => `@${reviewer}`).join(", ")}.`);
    } else if (!input.codeownersFound) {
      lines.push("", "CODEOWNERS was not found, so no reviewer was requested.");
    }
  }
  if (input.reran) {
    lines.push("", `Reran failed jobs (${input.history.reruns} of ${input.rerunMax} for this pull request).`);
  }
  if (input.notes.length > 0) lines.push("", ...input.notes);
  return lines.join("\n");
}

function neutralizeMentions(text: string): string {
  return text.replace(/@(?=[A-Za-z0-9])/g, "@ ");
}
