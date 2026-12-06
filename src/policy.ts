import type { ActionName, Cause, History } from "./types.js";

export interface PolicyWhen {
  cause: Cause | Cause[];
  confidence?: string;
}

export interface PolicyLimits {
  max_reruns_per_pr?: number;
  max_handbacks_per_pr?: number;
}

export interface Policy {
  when: PolicyWhen;
  do: ActionName[];
  limits?: PolicyLimits;
}

export interface ActionPlan {
  intended: ActionName[];
  actions: ActionName[];
  taken: ActionName | "none";
  notes: string[];
  skippedReason: string | null;
}

const PRIMARY: readonly ActionName[] = [
  "comment_with_handback",
  "escalate",
  "rerun_failed_jobs",
  "comment",
  "label",
  "summary_only",
];

export function matchesConfidence(value: number, predicate: string | undefined): boolean {
  if (!predicate) return true;
  const match = predicate.trim().match(/^(>=|<=|>|<|==|=)\s*([0-9]*\.?[0-9]+)$/);
  if (!match) return false;
  const op = match[1];
  const target = Number(match[2]);
  if (!Number.isFinite(target)) return false;
  switch (op) {
    case ">=":
      return value >= target;
    case "<=":
      return value <= target;
    case ">":
      return value > target;
    case "<":
      return value < target;
    default:
      return value === target;
  }
}

export function selectPolicy(
  policies: readonly Policy[],
  cause: Cause,
  confidence: number,
): Policy | null {
  for (const policy of policies) {
    const causes = Array.isArray(policy.when.cause) ? policy.when.cause : [policy.when.cause];
    if (!causes.includes(cause)) continue;
    if (!matchesConfidence(confidence, policy.when.confidence)) continue;
    return policy;
  }
  return null;
}

export function planActions(input: {
  policy: Policy | null;
  history: History;
  runId: number | null;
  fork: boolean;
  headMoved: boolean;
  budgetExceeded: boolean;
  defaultMaxReruns: number;
  defaultMaxHandbacks: number;
}): ActionPlan {
  if (input.headMoved) {
    return {
      intended: [],
      actions: [],
      taken: "none",
      notes: ["The pull request head moved after this failure."],
      skippedReason: "head commit moved",
    };
  }

  const notes: string[] = [];
  const intended = input.policy ? [...input.policy.do] : (["escalate"] as ActionName[]);
  if (!input.policy) notes.push("No policy matched; escalating.");

  const maxReruns = input.policy?.limits?.max_reruns_per_pr ?? input.defaultMaxReruns;
  const maxHandbacks = input.policy?.limits?.max_handbacks_per_pr ?? input.defaultMaxHandbacks;
  const actions: ActionName[] = [];
  let droppedRerun = false;
  let droppedHandback = false;

  for (const action of intended) {
    if (action === "rerun_failed_jobs") {
      if (input.fork) {
        notes.push("Fork pull requests are not rerun.");
        droppedRerun = true;
        continue;
      }
      if (!input.runId) {
        notes.push("No workflow run id was available to rerun.");
        droppedRerun = true;
        continue;
      }
      if (input.history.reruns >= maxReruns) {
        notes.push("Rerun cap for this pull request is reached.");
        droppedRerun = true;
        continue;
      }
      if (input.history.rerun_run_ids.includes(input.runId)) {
        notes.push("This run was already rerun.");
        droppedRerun = true;
        continue;
      }
      if (input.budgetExceeded) {
        notes.push("Daily action budget is reached.");
        droppedRerun = true;
        continue;
      }
    }
    if (action === "comment_with_handback") {
      if (input.history.handbacks >= maxHandbacks) {
        notes.push("Hand-back cap for this pull request is reached.");
        droppedHandback = true;
        continue;
      }
      if (input.budgetExceeded) {
        notes.push("Daily action budget is reached.");
        droppedHandback = true;
        continue;
      }
    }
    actions.push(action);
  }

  if (droppedHandback && !actions.includes("escalate")) actions.push("escalate");
  if (
    droppedRerun &&
    !actions.some((action) =>
      ["comment", "comment_with_handback", "escalate", "summary_only"].includes(action),
    )
  ) {
    actions.push("escalate");
  }

  return {
    intended,
    actions,
    taken: primary(actions),
    notes,
    skippedReason: null,
  };
}

export function primary(actions: readonly ActionName[]): ActionName | "none" {
  for (const name of PRIMARY) {
    if (actions.includes(name)) return name;
  }
  return "none";
}
