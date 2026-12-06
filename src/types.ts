export const CAUSES = [
  "flaky",
  "infra",
  "setup",
  "missing_context",
  "dependency",
  "code_bug",
  "scope_rejected",
  "review_rejected",
  "duplicate",
  "abandoned",
  "unknown",
] as const;

export type Cause = (typeof CAUSES)[number];

export const ACTION_NAMES = [
  "rerun_failed_jobs",
  "comment",
  "comment_with_handback",
  "label",
  "escalate",
  "summary_only",
] as const;

export type ActionName = (typeof ACTION_NAMES)[number];

export type DetectedBy = "author" | "branch_prefix" | "body_signature" | "commit_trailer";

export interface Evidence {
  job: string;
  step: string;
  excerpt: string;
  line: number | null;
}

export interface AgentInfo {
  name: string;
  detected_by: DetectedBy;
  task_hint: string | null;
}

export interface History {
  attempt: number;
  reruns: number;
  handbacks: number;
  rerun_run_ids: number[];
}

export interface LlmSuggestion {
  cause: Cause;
  explanation: string;
  provider: string;
}

export interface BotfaultRecord {
  schema: "botfault/v1";
  repo: string;
  pr: number;
  head_sha: string;
  run_id: number | null;
  event: "ci_failed" | "pr_closed";
  agent: AgentInfo;
  cause: Cause;
  subcause: string | null;
  confidence: number;
  classifier: "rules";
  rule_id: string | null;
  evidence: Evidence[];
  history: {
    attempt: number;
    reruns_used: number;
    handbacks_used: number;
  };
  action: {
    taken: ActionName | "none";
    dry_run: boolean;
    planned: ActionName[];
    performed: string[];
    skipped_reason: string | null;
    notes: string[];
  };
  explanation: string;
  suggested_repo_fix: string | null;
  llm_consulted: boolean;
  llm_suggestion: LlmSuggestion | null;
  ts: string;
}

export function isCause(value: string): value is Cause {
  return (CAUSES as readonly string[]).includes(value);
}

export function emptyHistory(): History {
  return { attempt: 0, reruns: 0, handbacks: 0, rerun_run_ids: [] };
}
