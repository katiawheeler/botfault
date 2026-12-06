import type { BotfaultConfig } from "./config.js";
import { parseConfig } from "./config.js";
import { detectAgent } from "./detect.js";
import { normalizeEvent } from "./event.js";
import type { CommentInfo, GitHub, ReviewInfo } from "./github-api.js";
import { consultLlm } from "./llm.js";
import { capLines, mentionedTestFiles, parseJobLog } from "./logs.js";
import { matchCodeowners } from "./codeowners.js";
import { historyFromComments, historyMarker } from "./history.js";
import { planActions, selectPolicy } from "./policy.js";
import { STICKY_MARKER, trustedStickyComment } from "./people.js";
import { publicError } from "./redact.js";
import { causeLabel, LABEL_COLORS, mentionFor, renderSticky, renderSummary } from "./render.js";
import { classify, type RuleContext } from "./rules.js";
import { isoTimestamp, roundConfidence } from "./text.js";
import type { ActionName, BotfaultRecord, History } from "./types.js";

export interface RunOptions {
  eventName: string;
  payload: unknown;
  dryRun: boolean;
  configPath: string;
  configText?: string;
  workflowFile?: string | null;
  github: GitHub;
  now?: () => Date;
  llmFetch?: typeof fetch;
  env?: Record<string, string | undefined>;
  uploadRecords?: (files: { name: string; body: string }[]) => Promise<void>;
  writeSummary?: (markdown: string) => Promise<void>;
  log?: (message: string) => void;
  warn?: (message: string) => void;
}

export interface RunResult {
  records: BotfaultRecord[];
  outputs: { cause: string; action: string; agent: string };
  errors: string[];
  warnings: string[];
}

const COMMUNICATIVE = new Set<ActionName>(["comment", "comment_with_handback", "escalate"]);

export async function runBotfault(options: RunOptions): Promise<RunResult> {
  const now = options.now ?? (() => new Date());
  const log = options.log ?? (() => undefined);
  const warn = options.warn ?? (() => undefined);
  const errors: string[] = [];
  const warnings: string[] = [];
  const records: BotfaultRecord[] = [];
  const summaries: string[] = [];

  const event = normalizeEvent(options.eventName, options.payload);
  if (event.kind === "ignore") {
    log(event.reason);
    await writeSummary(options, `## botfault\n\nIgnored: ${event.reason}`);
    return result(records, errors, warnings);
  }
  if (event.workflowName === "agent-ci-triage") {
    log("Ignoring the botfault workflow's own run.");
    await writeSummary(options, "## botfault\n\nIgnored: this is the botfault workflow.");
    return result(records, errors, warnings);
  }

  const config = await loadConfig(options, log);
  let prNumbers = [...event.prNumbers];
  if (prNumbers.length === 0 && event.headSha) {
    prNumbers = await lookupPullRequest(options.github, event.headSha, warn);
  }
  if (prNumbers.length === 0) {
    log("No pull request is associated with this event.");
    await writeSummary(options, "## botfault\n\nNo pull request is associated with this event.");
    return result(records, errors, warnings);
  }

  const codeowners = new CodeownersCache(options.github);
  for (const prNumber of prNumbers.slice(0, 5)) {
    try {
      const outcome = await triagePullRequest({
        options,
        config,
        prNumber,
        event,
        now: now(),
        log,
        warn,
        codeowners,
      });
      warnings.push(...outcome.warnings);
      errors.push(...outcome.errors);
      if (outcome.record) {
        records.push(outcome.record);
        summaries.push(renderSummary(outcome.record));
      }
    } catch (error) {
      errors.push(`PR #${prNumber}: ${publicError(error)}`);
    }
  }

  if (records.length > 0 && options.uploadRecords) {
    try {
      await options.uploadRecords(
        records.map((record) => ({
          name: `botfault-record-pr-${record.pr}.json`,
          body: `${JSON.stringify(record, null, 2)}\n`,
        })),
      );
    } catch (error) {
      errors.push(`artifact: ${publicError(error)}`);
    }
  }
  if (summaries.length > 0) await writeSummary(options, summaries.join("\n\n"));
  const names = options.github.repo();
  for (const record of records) {
    log(
      `botfault ${names.owner}/${names.repo}#${record.pr} cause=${record.cause} action=${record.action.taken} dry_run=${record.action.dry_run}`,
    );
  }
  return result(records, errors, warnings);
}

async function triagePullRequest(input: {
  options: RunOptions;
  config: BotfaultConfig;
  prNumber: number;
  event: ReturnType<typeof normalizeEvent>;
  now: Date;
  log: (message: string) => void;
  warn: (message: string) => void;
  codeowners: CodeownersCache;
}): Promise<{ record: BotfaultRecord | null; errors: string[]; warnings: string[] }> {
  const { options, config, prNumber, event } = input;
  const pr = await options.github.getPullRequest(prNumber);
  const agent = detectAgent(
    {
      authorLogin: pr.userLogin,
      branch: pr.headRef,
      body: pr.body,
      commitMessages: pr.commitMessages,
    },
    config.detect,
  );
  if (!agent) {
    input.log(`PR #${prNumber} is not an agent pull request.`);
    return { record: null, errors: [], warnings: [] };
  }

  const [changedPaths, commentListing, reviews, reviewComments] = await Promise.all([
    options.github.listPullRequestFiles(prNumber),
    options.github.listIssueComments(prNumber),
    options.github.listReviews(prNumber),
    options.github.listReviewComments(prNumber),
  ]);
  const issueComments = commentListing.comments;

  const headSha = event.headSha ?? pr.headSha;
  let headMoved = Boolean(event.headSha && pr.headSha && event.headSha !== pr.headSha);
  const collected = await collectFailedLogs(options, config, event, input.warn);
  const lines = collected.lines;
  const priorSuccess = await sameShaSucceeded(options, event, headSha);
  const checks = event.kind === "ci_failed" && headSha ? await safeChecks(options, headSha, input.warn) : [];
  const ctx: RuleContext = {
    event: event.kind === "pr_closed" ? "pr_closed" : "ci_failed",
    lines,
    changedPaths,
    prTitle: pr.title,
    prBody: pr.body,
    comments: issueComments.map(asActor),
    reviews: reviews.map(asReview),
    reviewComments: reviewComments.map(asActor),
    priorSuccess,
    checks,
    largeChangeFiles: config.scope.large_change_files,
    testFiles: collected.testFiles,
  };
  const hit = classify(ctx, config.classify.customRules);
  const llm = headMoved
    ? { consulted: false, suggestion: null }
    : await consultLlm({
        mode: config.classify.mode,
        llm: config.classify.llm,
        cause: hit.cause,
        lines,
        env: options.env ?? {},
        fetchImpl: options.llmFetch ?? fetch,
        log: input.log,
      });

  try {
    const fresh = await options.github.getPullRequest(prNumber);
    if ((event.headSha && fresh.headSha !== event.headSha) || fresh.headSha !== pr.headSha) headMoved = true;
  } catch (error) {
    input.warn(`Could not refresh the pull request head: ${publicError(error)}`);
  }

  const writer = await options.github.viewer();
  const trustedSticky = trustedStickyComment(issueComments, writer);
  const historyBlocked = !commentListing.complete && !trustedSticky;
  const prior = historyBlocked ? blockedHistory() : historyFromComments(issueComments, writer);
  if (historyBlocked) {
    input.warn("Comment history was incomplete, so reruns and hand-backs were skipped.");
  }
  const budget = await readBudget(options, config, input.now, input.warn);
  const policy = selectPolicy(config.policies, hit.cause, hit.confidence);
  const fork = pr.headRepoFullName !== pr.baseRepoFullName;
  const plan = planActions({
    policy,
    history: prior,
    runId: event.runId,
    fork,
    headMoved,
    budgetExceeded: budget.exceeded,
    defaultMaxReruns: config.budget.max_reruns_per_pr,
    defaultMaxHandbacks: Math.min(config.handback.max_per_pr, config.budget.max_handbacks_per_pr),
  });
  if (budget.note) plan.notes.push(budget.note);

  const errors: string[] = [];
  const warnings: string[] = [];
  const performed: string[] = [];
  let reviewers: string[] = [];
  let codeownersFound = false;

  if (!plan.skippedReason && !options.dryRun && plan.actions.includes("rerun_failed_jobs") && event.runId) {
    try {
      await options.github.rerunFailedJobs(event.runId);
      performed.push("rerun_failed_jobs");
    } catch (error) {
      errors.push(`rerun: ${publicError(error)}`);
    }
  }

  if (!plan.skippedReason && !options.dryRun) {
    const label = causeLabel(config.labels.prefix, hit.cause);
    try {
      await options.github.ensureLabel(label, LABEL_COLORS[hit.cause], `botfault cause: ${hit.cause}`);
      await options.github.addLabels(prNumber, [label]);
      performed.push("label");
    } catch (error) {
      warnings.push(`label: ${publicError(error)}`);
    }
  }

  if (
    !plan.skippedReason &&
    !options.dryRun &&
    plan.actions.includes("escalate") &&
    config.escalate.reviewers_from === "CODEOWNERS" &&
    config.escalate.notify.includes("pr_comment")
  ) {
    const text = await input.codeowners.load();
    codeownersFound = text !== null;
    if (text) {
      const matched = matchCodeowners(text, changedPaths);
      reviewers = matched.reviewers.filter((reviewer) => reviewer.toLowerCase() !== pr.userLogin.toLowerCase());
      try {
        if (reviewers.length > 0 || matched.teams.length > 0) {
          await options.github.requestReviewers(prNumber, reviewers, matched.teams);
          performed.push("request_reviewers");
        } else {
          plan.notes.push("CODEOWNERS has no owner for the changed files.");
        }
      } catch (error) {
        reviewers = [];
        warnings.push(`reviewers: ${publicError(error)}`);
        plan.notes.push("CODEOWNERS reviewers could not be requested.");
      }
    }
  }

  const reran = performed.includes("rerun_failed_jobs");
  const willComment =
    !plan.skippedReason &&
    (options.dryRun || reran || plan.actions.some((action) => COMMUNICATIVE.has(action)));
  const willHandback = willComment && !options.dryRun && plan.actions.includes("comment_with_handback");
  let stored = nextHistory(prior, {
    reran,
    handed: willHandback,
    runId: event.runId,
  });
  const planned = plan.skippedReason ? [] : dedupe<ActionName>([...plan.actions, "label"]);
  const handbackMax =
    policy?.limits?.max_handbacks_per_pr ??
    Math.min(config.handback.max_per_pr, config.budget.max_handbacks_per_pr);
  const rerunMax = policy?.limits?.max_reruns_per_pr ?? config.budget.max_reruns_per_pr;
  const mention = mentionFor(agent.name, config.handback.mentions);

  if (willComment && !historyBlocked) {
    const body = limitComment(
      renderSticky({
        history: stored,
        dryRun: options.dryRun,
        hit,
        agentName: agent.name,
        detectedBy: agent.detected_by,
        planned,
        notes: plan.notes,
        mention,
        handbackIndex: prior.handbacks + 1,
        handbackMax,
        reran,
        rerunMax,
        reviewers,
        codeownersFound,
      }),
    );
    try {
      await options.github.createOrUpdateComment(prNumber, body);
      performed.push(options.dryRun ? "dry_run_comment" : commentPerformed(plan.actions));
    } catch (error) {
      errors.push(`comment: ${publicError(error)}`);
      if (willHandback) {
        stored = nextHistory(prior, { reran, handed: false, runId: event.runId });
      }
      try {
        await options.github.createOrUpdateComment(
          prNumber,
          `${STICKY_MARKER}\n${historyMarker(stored)}\n\nbotfault recorded this attempt, and the full comment could not be posted.\n`,
        );
      } catch (fallback) {
        warnings.push(`comment fallback: ${publicError(fallback)}`);
      }
    }
  }

  const names = options.github.repo();
  const record: BotfaultRecord = {
    schema: "botfault/v1",
    repo: `${names.owner}/${names.repo}`,
    pr: pr.number,
    head_sha: headSha,
    run_id: event.runId,
    event: event.kind === "pr_closed" ? "pr_closed" : "ci_failed",
    agent,
    cause: hit.cause,
    subcause: hit.subcause,
    confidence: roundConfidence(hit.confidence),
    classifier: "rules",
    rule_id: hit.id === "unknown" ? null : hit.id,
    evidence: hit.evidence,
    history: {
      attempt: prior.attempt + 1,
      reruns_used: prior.reruns,
      handbacks_used: prior.handbacks,
    },
    action: {
      taken: plan.skippedReason ? "none" : plan.taken,
      dry_run: options.dryRun,
      planned,
      performed,
      skipped_reason: plan.skippedReason,
      notes: plan.notes,
    },
    explanation: hit.explanation,
    suggested_repo_fix: hit.suggestedRepoFix,
    llm_consulted: llm.consulted,
    llm_suggestion: llm.suggestion,
    ts: isoTimestamp(input.now),
  };
  return { record, errors, warnings };
}

function commentPerformed(actions: readonly ActionName[]): string {
  if (actions.includes("comment_with_handback")) return "comment_with_handback";
  if (actions.includes("escalate")) return "escalate";
  return "comment";
}

function blockedHistory(): History {
  return { attempt: 0, reruns: Number.MAX_SAFE_INTEGER, handbacks: Number.MAX_SAFE_INTEGER, rerun_run_ids: [] };
}

function nextHistory(
  prior: History,
  change: { reran: boolean; handed: boolean; runId: number | null },
): History {
  return {
    attempt: prior.attempt + 1,
    reruns: prior.reruns + (change.reran ? 1 : 0),
    handbacks: prior.handbacks + (change.handed ? 1 : 0),
    rerun_run_ids:
      change.reran && change.runId !== null ? [...prior.rerun_run_ids, change.runId] : [...prior.rerun_run_ids],
  };
}

function limitComment(body: string): string {
  if (body.length <= 60_000) return body;
  return `${body.slice(0, 59_000)}\n\n[truncated]\n`;
}

function dedupe<T>(values: T[]): T[] {
  return [...new Set(values)];
}

function asActor(comment: CommentInfo): RuleContext["comments"][number] {
  return { login: comment.userLogin, type: comment.userType, body: comment.body };
}

function asReview(review: ReviewInfo): RuleContext["reviews"][number] {
  return { login: review.userLogin, type: review.userType, state: review.state, body: review.body };
}

async function collectFailedLogs(
  options: RunOptions,
  config: BotfaultConfig,
  event: ReturnType<typeof normalizeEvent>,
  warn: (message: string) => void,
): Promise<{ lines: RuleContext["lines"]; testFiles: string[] }> {
  if (event.kind !== "ci_failed" || !event.runId) return { lines: [], testFiles: [] };
  const jobs = await options.github.listJobs(event.runId);
  const failed = jobs.filter((job) => job.conclusion === "failure" || job.conclusion === "timed_out");
  const lines: RuleContext["lines"] = [];
  const testFiles = new Set<string>();
  for (const job of failed) {
    let parsed: RuleContext["lines"];
    try {
      parsed = parseJobLog(job.name, await options.github.downloadJobLogs(job.id));
    } catch (error) {
      warn(`Could not download logs for ${job.name}: ${publicError(error)}`);
      const fallback = job.steps.map((step) => `${step.name} ${step.conclusion ?? ""}`).join("\n");
      parsed = parseJobLog(job.name, fallback);
    }
    for (const file of mentionedTestFiles(parsed)) testFiles.add(file);
    lines.push(...capLines(parsed, config.logs.max_chars, config.logs.context_lines));
  }
  return { lines, testFiles: [...testFiles] };
}

async function sameShaSucceeded(
  options: RunOptions,
  event: ReturnType<typeof normalizeEvent>,
  headSha: string,
): Promise<boolean> {
  if (event.kind !== "ci_failed" || !headSha) return false;
  try {
    const runs = await options.github.listRunsForSha(headSha);
    return runs.some(
      (run) =>
        run.id !== event.runId &&
        run.conclusion === "success" &&
        (event.workflowName ? run.name === event.workflowName : true),
    );
  } catch (error) {
    options.warn?.(publicError(error));
    return false;
  }
}

async function safeChecks(
  options: RunOptions,
  sha: string,
  warn: (message: string) => void,
): Promise<RuleContext["checks"]> {
  try {
    return await options.github.listChecks(sha);
  } catch (error) {
    warn(`Could not list checks: ${publicError(error)}`);
    return [];
  }
}

async function readBudget(
  options: RunOptions,
  config: BotfaultConfig,
  now: Date,
  warn: (message: string) => void,
): Promise<{ exceeded: boolean; note: string | null }> {
  if (!options.workflowFile) return { exceeded: false, note: null };
  try {
    const count = await options.github.countWorkflowRunsToday(options.workflowFile, now.toISOString().slice(0, 10));
    if (count === null) return { exceeded: false, note: "Daily budget was not checked." };
    return { exceeded: count > config.budget.max_actions_per_day, note: null };
  } catch (error) {
    warn(`Daily budget was not checked: ${publicError(error)}`);
    return { exceeded: false, note: "Daily budget was not checked." };
  }
}

async function lookupPullRequest(
  github: GitHub,
  sha: string,
  warn: (message: string) => void,
): Promise<number[]> {
  try {
    const number = await github.findPullRequestForSha(sha);
    return number === null ? [] : [number];
  } catch (error) {
    warn(`Could not find a pull request for ${sha}: ${publicError(error)}`);
    return [];
  }
}

async function loadConfig(options: RunOptions, log: (message: string) => void): Promise<BotfaultConfig> {
  if (options.configText !== undefined) return parseConfig(options.configText);
  const branch = await options.github.defaultBranch();
  const text = await options.github.getFile(options.configPath, branch);
  if (text === null) {
    log(`Config ${options.configPath} was not found on ${branch}. Using built-in defaults.`);
    return parseConfig(null);
  }
  return parseConfig(text);
}

class CodeownersCache {
  private value: string | null | undefined;

  constructor(private readonly github: GitHub) {}

  async load(): Promise<string | null> {
    if (this.value !== undefined) return this.value;
    const branch = await this.github.defaultBranch();
    for (const path of [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]) {
      const text = await this.github.getFile(path, branch);
      if (text) {
        this.value = text;
        return text;
      }
    }
    this.value = null;
    return null;
  }
}

function result(records: BotfaultRecord[], errors: string[], warnings: string[]): RunResult {
  const first = records[0];
  return {
    records,
    outputs: {
      cause: first?.cause ?? "",
      action: first?.action.taken ?? "none",
      agent: first?.agent.name ?? "",
    },
    errors,
    warnings,
  };
}

async function writeSummary(options: RunOptions, markdown: string): Promise<void> {
  if (!options.writeSummary) return;
  await options.writeSummary(markdown);
}
