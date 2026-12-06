export interface NormalizedEvent {
  kind: "ci_failed" | "pr_closed" | "ignore";
  reason: string;
  prNumbers: number[];
  headSha: string | null;
  runId: number | null;
  workflowName: string | null;
}

export function normalizeEvent(eventName: string, payload: unknown): NormalizedEvent {
  if (!isRecord(payload)) return ignore("The event payload was empty.");
  if (eventName === "workflow_run") return normalizeWorkflowRun(payload);
  if (eventName === "pull_request") return normalizePullRequest(payload);
  return ignore(`Event ${eventName} is not handled.`);
}

export function workflowFileFromEnv(env: Record<string, string | undefined>): string | null {
  const ref = env.GITHUB_WORKFLOW_REF ?? "";
  const match = ref.match(/\.github\/workflows\/([^@\s]+)/);
  return match?.[1] ?? null;
}

function normalizeWorkflowRun(payload: Record<string, unknown>): NormalizedEvent {
  const run = asRecord(payload.workflow_run);
  if (!run) return ignore("workflow_run payload is missing workflow_run.");
  const action = asString(payload.action);
  if (action !== "completed") return ignore(`workflow_run action ${action ?? "unknown"} is not completed.`);
  const conclusion = asString(run.conclusion);
  if (conclusion !== "failure" && conclusion !== "timed_out") {
    return ignore(`Workflow conclusion ${conclusion ?? "unknown"} is not a failure.`);
  }
  const numbers = asArray(run.pull_requests)
    .map((item) => (isRecord(item) ? asNumber(item.number) : null))
    .filter((item): item is number => item !== null);
  return {
    kind: "ci_failed",
    reason: "",
    prNumbers: numbers,
    headSha: asString(run.head_sha),
    runId: asNumber(run.id),
    workflowName: asString(run.name),
  };
}

function normalizePullRequest(payload: Record<string, unknown>): NormalizedEvent {
  const action = asString(payload.action);
  if (action !== "closed") return ignore("pull_request action is not closed.");
  const pr = asRecord(payload.pull_request);
  if (!pr) return ignore("pull_request payload is missing pull_request.");
  if (pr.merged === true) return ignore("The pull request merged.");
  const number = asNumber(pr.number);
  const head = asRecord(pr.head);
  return {
    kind: "pr_closed",
    reason: "",
    prNumbers: number === null ? [] : [number],
    headSha: head ? asString(head.sha) : null,
    runId: null,
    workflowName: null,
  };
}

function ignore(reason: string): NormalizedEvent {
  return {
    kind: "ignore",
    reason,
    prNumbers: [],
    headSha: null,
    runId: null,
    workflowName: null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
  return null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
