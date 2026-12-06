import {
  changedTouchesTests,
  evidenceFrom,
  findLine,
  findLines,
  mentionedTestFiles,
  type LogLine,
} from "./logs.js";
import type { Cause, Evidence } from "./types.js";
import { roundConfidence } from "./text.js";

export interface ActorText {
  login: string;
  type: string;
  body: string;
}

export interface ReviewText extends ActorText {
  state: string;
}

export interface CheckSignal {
  name: string;
  conclusion: string | null;
  status: string | null;
}

export interface RuleContext {
  event: "ci_failed" | "pr_closed";
  lines: LogLine[];
  changedPaths: string[];
  prTitle: string;
  prBody: string;
  comments: ActorText[];
  reviews: ReviewText[];
  reviewComments: ActorText[];
  priorSuccess: boolean;
  checks: CheckSignal[];
  largeChangeFiles: number;
  testFiles?: readonly string[];
}

export interface RuleHit {
  id: string;
  cause: Cause;
  subcause: string | null;
  confidence: number;
  explanation: string;
  suggestedRepoFix: string | null;
  evidence: Evidence[];
}

export interface CompiledCustomRule {
  id: string;
  cause: Cause;
  confidence: number;
  subcause: string | null;
  test: (text: string) => boolean;
}

interface BuiltinRule {
  id: string;
  match: (ctx: RuleContext) => RuleHit | null;
}

const MANIFEST =
  /(?:^|\/)(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|requirements\.txt|poetry\.lock|Pipfile\.lock|go\.mod|go\.sum|Cargo\.toml|Cargo\.lock|Gemfile\.lock|composer\.lock|bun\.lockb?)$/;

const MODULE_SPEC =
  /(?:Cannot find module|Module not found: (?:Error: )?Can't resolve|error TS2307: Cannot find module)\s+['"]([^'"]+)['"]/i;

export function classify(ctx: RuleContext, custom: readonly CompiledCustomRule[]): RuleHit {
  const customHit = matchCustom(ctx, custom);
  if (customHit) return applyFlakyGuard(customHit, ctx);
  for (const rule of builtinRules) {
    const hit = rule.match(ctx);
    if (hit) return applyFlakyGuard(hit, ctx);
  }
  return unknownHit(ctx);
}

export function applyFlakyGuard(hit: RuleHit, ctx: RuleContext): RuleHit {
  if (hit.cause !== "flaky") return hit;
  const tests = ctx.testFiles ?? mentionedTestFiles(ctx.lines);
  if (!changedTouchesTests(ctx.changedPaths, tests)) return hit;
  return {
    id: "guard-flake-changed-test",
    cause: "unknown",
    subcause: "flake_signal_on_changed_test",
    confidence: 0.55,
    explanation:
      "A flake signal matched, and a changed file is the failing test. The failure stays unknown so a real bug is not rerun and ignored.",
    suggestedRepoFix: null,
    evidence: hit.evidence,
  };
}

export const builtinRules: readonly BuiltinRule[] = [
  { id: "closed-duplicate", match: closedDuplicate },
  { id: "closed-abandoned-stale", match: closedAbandonedStale },
  { id: "closed-review-rejected", match: closedReviewRejected },
  { id: "closed-scope", match: closedScope },
  { id: "closed-abandoned-quiet", match: closedAbandonedQuiet },
  { id: "flake-rerun-green", match: flakeRerunGreen },
  { id: "flake-known-signature", match: flakeKnownSignature },
  { id: "infra-runner", match: infraRunner },
  { id: "infra-network", match: infraNetwork },
  { id: "setup-approval", match: setupApproval },
  { id: "setup-secret", match: setupSecret },
  { id: "setup-missing-tool", match: setupMissingTool },
  { id: "ctx-missing-script", match: ctxMissingScript },
  { id: "ctx-wrong-runner", match: ctxWrongRunner },
  { id: "ctx-lint-config", match: ctxLintConfig },
  { id: "ctx-generated", match: ctxGenerated },
  { id: "dep-resolve", match: depResolve },
  { id: "dep-module-lockfile", match: depModuleLockfile },
  { id: "code-compile", match: codeCompile },
  { id: "code-assertion", match: codeAssertion },
];

export const builtinRuleIds: readonly string[] = builtinRules.map((rule) => rule.id);

function matchCustom(ctx: RuleContext, rules: readonly CompiledCustomRule[]): RuleHit | null {
  const extra =
    ctx.event === "pr_closed"
      ? [...ctx.comments.map((comment) => comment.body), ...ctx.reviewComments.map((comment) => comment.body)]
      : [];
  for (const rule of rules) {
    const line = ctx.lines.find((entry) => rule.test(entry.text));
    const extraHit = extra.find((entry) => rule.test(entry));
    if (!line && !extraHit) continue;
    const evidence: Evidence[] = line
      ? [evidenceFrom(line)]
      : [
          {
            job: "pull request",
            step: "comment",
            excerpt: (extraHit ?? "").replace(/\s+/g, " ").slice(0, 240),
            line: null,
          },
        ];
    return {
      id: rule.id,
      cause: rule.cause,
      subcause: rule.subcause,
      confidence: roundConfidence(rule.confidence),
      explanation: `Custom rule ${rule.id} matched.`,
      suggestedRepoFix:
        rule.cause === "missing_context" ? "Add the missing convention to AGENTS.md." : null,
      evidence,
    };
  }
  return null;
}

function unknownHit(ctx: RuleContext): RuleHit {
  const interesting = findLines(
    ctx.lines,
    /error|fail|exception|cannot find|unknown option|econn|timeout/i,
    2,
  );
  return {
    id: "unknown",
    cause: "unknown",
    subcause: null,
    confidence: ctx.event === "pr_closed" ? 0.3 : 0.2,
    explanation:
      ctx.event === "pr_closed"
        ? "The pull request was closed unmerged and no rejection rule matched."
        : interesting.length === 0
          ? "No failed log lines were available."
          : "No rule matched these logs.",
    suggestedRepoFix: null,
    evidence: interesting.map(evidenceFrom),
  };
}

function closedDuplicate(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "pr_closed") return null;
  const pattern = /duplicate of\s+(?:#\d+|https?:\/\/github\.com\/\S+\/pull\/\d+)/i;
  const text = humanAndBotText(ctx).find((entry) => pattern.test(entry.body));
  if (!text) return null;
  return makeHit({
    id: "closed-duplicate",
    cause: "duplicate",
    subcause: "duplicate_reference",
    confidence: 0.86,
    explanation: "A closing comment points at another pull request that does the same work.",
    evidence: [commentEvidence(text.body)],
  });
}

function closedAbandonedStale(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "pr_closed") return null;
  if (hasHumanInteraction(ctx)) return null;
  const stale = ctx.comments.find(
    (comment) =>
      isBotActor(comment) &&
      /stale|inactive|closing this pull request because/i.test(comment.body),
  );
  if (!stale) return null;
  return makeHit({
    id: "closed-abandoned-stale",
    cause: "abandoned",
    subcause: "stale_close",
    confidence: 0.84,
    explanation: "A stale-bot close happened with no human review.",
    evidence: [commentEvidence(stale.body)],
  });
}

function closedReviewRejected(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "pr_closed") return null;
  const changes = ctx.reviews.find(
    (review) => !isBotActor(review) && review.state.toUpperCase() === "CHANGES_REQUESTED",
  );
  const reviewComment = ctx.reviewComments.find((comment) => !isBotActor(comment) && !isOurs(comment.body));
  if (!changes && !reviewComment) return null;
  const body = changes?.body || reviewComment?.body || "A reviewer requested changes.";
  return makeHit({
    id: "closed-review-rejected",
    cause: "review_rejected",
    subcause: changes ? "changes_requested" : "review_comment",
    confidence: 0.8,
    explanation: "The pull request was closed after a human review asked for a different result.",
    evidence: [commentEvidence(body)],
  });
}

function closedScope(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "pr_closed") return null;
  const tooBig = ctx.changedPaths.length >= ctx.largeChangeFiles;
  const comment = humanTexts(ctx).find((entry) =>
    /too (?:big|large)|out of scope|oversized|not the right direction/i.test(entry),
  );
  if (!tooBig && !comment) return null;
  return makeHit({
    id: "closed-scope",
    cause: "scope_rejected",
    subcause: tooBig ? "large_diff" : "scope_comment",
    confidence: 0.74,
    explanation: tooBig
      ? `The pull request was closed unmerged after touching ${ctx.changedPaths.length} files.`
      : "A human comment rejected the change as out of scope.",
    evidence: [commentEvidence(comment ?? `${ctx.changedPaths.length} files changed`)],
  });
}

function closedAbandonedQuiet(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "pr_closed") return null;
  if (hasHumanInteraction(ctx)) return null;
  return makeHit({
    id: "closed-abandoned-quiet",
    cause: "abandoned",
    subcause: "no_human_interaction",
    confidence: 0.72,
    explanation: "The agent pull request was closed with no human review or comment.",
    evidence: [],
  });
}

function flakeRerunGreen(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "ci_failed") return null;
  const retries = findLines(ctx.lines, /passed on retry|retry \d+ (?:succeeded|passed)|attempt \d+ passed/i, 100);
  const retry = retries[0] ?? null;
  if (!ctx.priorSuccess && !retry) return null;
  if (!ctx.priorSuccess && separateFailureRemains(ctx.lines)) return null;
  return makeHit({
    id: "flake-rerun-green",
    cause: "flaky",
    subcause: ctx.priorSuccess ? "same_sha_green" : "in_job_retry",
    confidence: 0.9,
    explanation: ctx.priorSuccess
      ? "The same commit has a green run and this failure, which is rerun evidence for a flake."
      : "The log shows a failure that passed on a retry inside the job.",
    evidence: retry ? [evidenceFrom(retry)] : [firstInteresting(ctx)],
  });
}

function flakeKnownSignature(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "ci_failed") return null;
  const line = findLine(ctx.lines, /marked as flaky|detected as flaky|\bflaky test\b/i);
  if (!line) return null;
  return makeHit({
    id: "flake-known-signature",
    cause: "flaky",
    subcause: "known_signature",
    confidence: 0.84,
    explanation: "The log names this failure as a known flake.",
    evidence: [evidenceFrom(line)],
  });
}

function infraRunner(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "ci_failed") return null;
  const oom = findLine(ctx.lines, /JavaScript heap out of memory|Reached heap limit|exit code 137/i);
  if (oom) {
    return makeHit({
      id: "infra-runner",
      cause: "infra",
      subcause: "oom",
      confidence: 0.9,
      explanation: "The runner process was killed or ran out of memory.",
      evidence: [evidenceFrom(oom)],
    });
  }
  const lost = findLine(
    ctx.lines,
    /runner has received a shutdown signal|The runner has lost|lost communication with the server/i,
  );
  if (lost) {
    return makeHit({
      id: "infra-runner",
      cause: "infra",
      subcause: "runner_lost",
      confidence: 0.92,
      explanation: "The GitHub-hosted runner went away before the job finished.",
      evidence: [evidenceFrom(lost)],
    });
  }
  const timeout = findLine(ctx.lines, /has exceeded the maximum execution time/i);
  if (!timeout) return null;
  return makeHit({
    id: "infra-runner",
    cause: "infra",
    subcause: "job_timeout",
    confidence: 0.86,
    explanation: "The job exceeded the runner's maximum execution time.",
    evidence: [evidenceFrom(timeout)],
  });
}

function infraNetwork(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "ci_failed") return null;
  const cases: { pattern: RegExp; subcause: string; explanation: string }[] = [
    {
      pattern: /getaddrinfo ENOTFOUND|Temporary failure in name resolution|no such host/i,
      subcause: "dns",
      explanation: "DNS resolution failed while talking to a remote host.",
    },
    {
      pattern: /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|i\/o timeout/i,
      subcause: "connection",
      explanation: "A network connection failed before the job could finish.",
    },
    {
      pattern: /502 Bad Gateway|503 Service Unavailable|504 Gateway Time-?out/i,
      subcause: "gateway",
      explanation: "A remote host returned a gateway error.",
    },
    {
      pattern: /API rate limit exceeded|secondary rate limit|429 Too Many Requests/i,
      subcause: "rate_limit",
      explanation: "A remote API rate limit stopped the job.",
    },
  ];
  for (const item of cases) {
    const line = findNonAssertion(ctx.lines, item.pattern);
    if (!line) continue;
    return makeHit({
      id: "infra-network",
      cause: "infra",
      subcause: item.subcause,
      confidence: 0.86,
      explanation: item.explanation,
      evidence: [evidenceFrom(line)],
    });
  }
  return null;
}

function setupApproval(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "ci_failed") return null;
  const line = findLine(ctx.lines, /awaiting approval|not approved to run|requires approval/i);
  if (line) {
    return makeHit({
      id: "setup-approval",
      cause: "setup",
      subcause: "workflow_not_approved",
      confidence: 0.9,
      explanation: "The workflow is waiting for a maintainer to approve it.",
      suggestedRepoFix: "Approve first-time workflow runs for the agents that open pull requests.",
      evidence: [evidenceFrom(line)],
    });
  }
  if (ctx.lines.length > 0) return null;
  const waiting = ctx.checks.find(
    (check) => check.conclusion === "action_required" || check.status === "waiting",
  );
  if (!waiting) return null;
  return makeHit({
    id: "setup-approval",
    cause: "setup",
    subcause: "workflow_not_approved",
    confidence: 0.9,
    explanation: `The check ${waiting.name} is waiting for approval and produced no logs.`,
    suggestedRepoFix: "Approve first-time workflow runs for the agents that open pull requests.",
    evidence: [
      {
        job: waiting.name,
        step: "check",
        excerpt: `check ${waiting.name} is ${waiting.conclusion ?? waiting.status ?? "waiting"}`,
        line: null,
      },
    ],
  });
}

function setupSecret(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "ci_failed") return null;
  const line = findLine(
    ctx.lines,
    /secret (?:is )?not (?:available|found|set)|Credentials could not be loaded|npm ERR! code E401|No auth token found/i,
  );
  if (!line) return null;
  return makeHit({
    id: "setup-secret",
    cause: "setup",
    subcause: "secret_unavailable",
    confidence: 0.84,
    explanation: "The job could not read a credential. Agent pull requests often cannot access secrets.",
    suggestedRepoFix: "Document which secrets exist for pull requests from agents, and keep them out of the logs.",
    evidence: [evidenceFrom(line)],
  });
}

function setupMissingTool(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "ci_failed") return null;
  const line = findLine(
    ctx.lines,
    /command not found: (?:node|npm|pnpm|yarn|python3?|pip|java|go|rustc|cargo|docker|make|gcc|ruby|bundle)\b|(?:node|npm|pnpm|yarn|python3?|pip|java|go|rustc|cargo|docker|make|gcc|ruby|bundle): command not found|Unable to locate executable file:/i,
  );
  if (!line) return null;
  return makeHit({
    id: "setup-missing-tool",
    cause: "setup",
    subcause: "missing_tool",
    confidence: 0.8,
    explanation: "A system tool the workflow expects is missing from the runner image.",
    suggestedRepoFix: "Install that tool in the workflow before agent jobs run.",
    evidence: [evidenceFrom(line)],
  });
}

function ctxMissingScript(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "ci_failed") return null;
  const line = findLine(
    ctx.lines,
    /Missing script:|npm ERR! Missing script|error Command ["'][^"']+["'] not found|No test specified|command not found: (?:vitest|jest|tsc|eslint|prettier|mocha|pytest|ruff)\b|(?:vitest|jest|tsc|eslint|prettier|mocha|pytest|ruff): command not found/i,
  );
  if (!line) return null;
  return makeHit({
    id: "ctx-missing-script",
    cause: "missing_context",
    subcause: "test_command_unknown",
    confidence: 0.86,
    explanation: "The script the agent ran is not defined in this repo.",
    suggestedRepoFix: "Add the test command to AGENTS.md.",
    evidence: [evidenceFrom(line)],
  });
}

function ctxWrongRunner(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "ci_failed") return null;
  const line = findLine(
    ctx.lines,
    /Unknown option ['"]?--runInBand|unknown option ['"]?--watchAll|unrecognized option ['"]?--testPathPattern|vitest: unknown option|jest: unrecognized option/i,
  );
  if (!line) return null;
  const jestFlags = /runInBand|watchAll|testPathPattern/i.test(line.text);
  return makeHit({
    id: "ctx-wrong-runner",
    cause: "missing_context",
    subcause: "test_command_unknown",
    confidence: 0.82,
    explanation: jestFlags
      ? "Agent used Jest flags; this repo runs Vitest. Test command is not in AGENTS.md."
      : "The test command used flags this repo's runner does not accept.",
    suggestedRepoFix: "Add the test command to AGENTS.md.",
    evidence: [evidenceFrom(line)],
  });
}

function ctxLintConfig(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "ci_failed") return null;
  const line = findLine(
    ctx.lines,
    /ESLint couldn't find a configuration|ESLint couldn't find the config|Failed to load config ["']eslint|No eslint configuration/i,
  );
  if (!line) return null;
  return makeHit({
    id: "ctx-lint-config",
    cause: "missing_context",
    subcause: "lint_config_missing",
    confidence: 0.8,
    explanation: "The agent invoked a linter config this repo does not use.",
    suggestedRepoFix: "Document the lint and format commands in AGENTS.md.",
    evidence: [evidenceFrom(line)],
  });
}

function ctxGenerated(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "ci_failed") return null;
  const line = findLine(
    ctx.lines,
    /generated files?(?: is| are) out of date|please regenerate|checked-in generated file/i,
  );
  if (!line) return null;
  return makeHit({
    id: "ctx-generated",
    cause: "missing_context",
    subcause: "generated_files",
    confidence: 0.78,
    explanation: "Generated files are stale. The agent did not run this repo's generate command.",
    suggestedRepoFix: "Document the generate command in AGENTS.md.",
    evidence: [evidenceFrom(line)],
  });
}

function depResolve(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "ci_failed") return null;
  const line = findLine(
    ctx.lines,
    /npm ERR! code ERESOLVE|Could not resolve dependency|Couldn't find any versions|ERR_PNPM_NO_MATCHING_VERSION|npm ERR! 404 Not Found/i,
  );
  if (!line) return null;
  return makeHit({
    id: "dep-resolve",
    cause: "dependency",
    subcause: "resolution",
    confidence: 0.82,
    explanation: "The package manager could not resolve a dependency.",
    suggestedRepoFix: "Pin the dependency and commit the lockfile using the repo's package manager.",
    evidence: [evidenceFrom(line)],
  });
}

function depModuleLockfile(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "ci_failed") return null;
  const line = findLine(ctx.lines, /Cannot find module|Module not found|error TS2307/i);
  if (!line) return null;
  const spec = moduleSpec(line.text);
  if (!spec || isRelativeModule(spec)) return null;
  if (!manifestChanged(ctx.changedPaths)) return null;
  return makeHit({
    id: "dep-module-lockfile",
    cause: "dependency",
    subcause: "missing_module",
    confidence: 0.8,
    explanation: `Module ${spec} could not be resolved after a manifest or lockfile change.`,
    suggestedRepoFix: "Pin the dependency and commit the lockfile using the repo's package manager.",
    evidence: [evidenceFrom(line)],
  });
}

function codeCompile(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "ci_failed") return null;
  const line = findLine(
    ctx.lines,
    /error TS\d+:|error\[E\d+\]:|Compilation failed|Cannot find module|Module not found|error TS2307/i,
  );
  if (!line) return null;
  const spec = moduleSpec(line.text);
  return makeHit({
    id: "code-compile",
    cause: "code_bug",
    subcause: spec ? "missing_import" : "compile_error",
    confidence: 0.8,
    explanation: spec
      ? `The change imports ${spec}, and the compiler cannot find it.`
      : "The change failed to compile.",
    evidence: [evidenceFrom(line)],
  });
}

function codeAssertion(ctx: RuleContext): RuleHit | null {
  if (ctx.event !== "ci_failed") return null;
  const snapshot = findLine(ctx.lines, /Snapshots? .+ obsolete|snapshot failed|toMatchSnapshot/i);
  if (snapshot) {
    return makeHit({
      id: "code-assertion",
      cause: "code_bug",
      subcause: "snapshot",
      confidence: 0.76,
      explanation: "A snapshot assertion failed.",
      evidence: [evidenceFrom(snapshot)],
    });
  }
  const line = findLine(
    ctx.lines,
    /AssertionError|Expected\b.+\breceived\b|FAIL\s+\S+\.(?:test|spec)\.|FAILED\s+\S+\.py|--- FAIL:|Tests:\s+\d+\s+failed|Assertion failed/i,
  );
  if (!line) return null;
  return makeHit({
    id: "code-assertion",
    cause: "code_bug",
    subcause: "test_failure",
    confidence: 0.78,
    explanation: "A test assertion failed in this change.",
    evidence: [evidenceFrom(line)],
  });
}

function makeHit(input: {
  id: string;
  cause: Cause;
  subcause: string | null;
  confidence: number;
  explanation: string;
  suggestedRepoFix?: string | null;
  evidence: Evidence[];
}): RuleHit {
  return {
    id: input.id,
    cause: input.cause,
    subcause: input.subcause,
    confidence: roundConfidence(input.confidence),
    explanation: input.explanation,
    suggestedRepoFix: input.suggestedRepoFix ?? null,
    evidence: input.evidence.filter((item) => item.excerpt.length > 0),
  };
}

function findNonAssertion(lines: readonly LogLine[], pattern: RegExp): LogLine | null {
  let assertionWindow = 0;
  let job = "";
  let step = "";
  for (const line of lines) {
    if (line.job !== job || line.step !== step) {
      assertionWindow = 0;
      job = line.job;
      step = line.step;
    }
    if (isAssertionText(line.text)) {
      assertionWindow = 6;
      continue;
    }
    if (assertionWindow > 0) {
      assertionWindow -= 1;
      continue;
    }
    pattern.lastIndex = 0;
    if (pattern.test(line.text)) return line;
  }
  return null;
}

function separateFailureRemains(lines: readonly LogLine[]): boolean {
  const unresolved = new Map<string, Set<string>>();
  for (const line of lines) {
    const context = `${line.job}\0${line.step}`;
    const files = mentionedTestFiles([line]);
    if (isFailureLine(line.text)) {
      const open = unresolved.get(context) ?? new Set<string>();
      for (const file of files) open.add(file);
      unresolved.set(context, open);
    }
    if (!isRetryLine(line.text)) continue;
    const open = unresolved.get(context);
    if (!open) continue;
    if (files.length === 0) {
      if (open.size === 1) open.clear();
      continue;
    }
    for (const file of files) {
      if (open.delete(file)) continue;
      const match = uniqueRetryAlias(file, open);
      if (match !== undefined) open.delete(match);
    }
  }
  for (const open of unresolved.values()) {
    if (open.size > 0) return true;
  }
  return false;
}

function uniqueRetryAlias(file: string, open: ReadonlySet<string>): string | undefined {
  const absolute = /^(?:[a-z]:)?\//i;
  const fileIsAbsolute = absolute.test(file);
  let match: string | undefined;
  for (const candidate of open) {
    if (absolute.test(candidate) === fileIsAbsolute) continue;
    const absolutePath = fileIsAbsolute ? file : candidate;
    const relativePath = fileIsAbsolute ? candidate : file;
    if (!absolutePath.endsWith(`/${relativePath}`)) continue;
    if (match !== undefined) return undefined;
    match = candidate;
  }
  return match;
}

function isFailureLine(text: string): boolean {
  return isAssertionText(text) || /\bFAIL(?:ED)?\b/.test(text);
}

function isRetryLine(text: string): boolean {
  return /passed on retry|retry \d+ (?:succeeded|passed)|attempt \d+ passed/i.test(text);
}

function isAssertionText(text: string): boolean {
  return /AssertionError|Expected\b.+\breceived\b|assert(?:ion)? failed|toBe\(|toEqual\(/i.test(text);
}

function moduleSpec(text: string): string | null {
  const match = text.match(MODULE_SPEC);
  return match?.[1] ?? null;
}

function isRelativeModule(spec: string): boolean {
  return spec.startsWith(".") || spec.startsWith("/");
}

function manifestChanged(paths: readonly string[]): boolean {
  return paths.some((path) => MANIFEST.test(path.replace(/\\/g, "/")));
}

function isBotActor(actor: { login: string; type: string }): boolean {
  return actor.type.toLowerCase() === "bot" || /\[bot\]$/i.test(actor.login);
}

function isOurs(body: string): boolean {
  return body.includes("<!-- botfault:sticky -->");
}

function humanTexts(ctx: RuleContext): string[] {
  return [...ctx.comments, ...ctx.reviewComments, ...ctx.reviews]
    .filter((entry) => !isBotActor(entry) && !isOurs(entry.body))
    .map((entry) => entry.body);
}

function humanAndBotText(ctx: RuleContext): ActorText[] {
  return [...ctx.comments, ...ctx.reviewComments].filter((entry) => !isOurs(entry.body));
}

function hasHumanInteraction(ctx: RuleContext): boolean {
  const humanReview = ctx.reviews.some((review) => !isBotActor(review) && review.state !== "");
  return humanTexts(ctx).length > 0 || humanReview;
}

function commentEvidence(body: string): Evidence {
  return {
    job: "pull request",
    step: "comment",
    excerpt: body.replace(/\s+/g, " ").replace(/<!--/g, "< !--").trim().slice(0, 240),
    line: null,
  };
}

function firstInteresting(ctx: RuleContext): Evidence {
  const line = findLine(ctx.lines, /error|fail|exception/i);
  if (line) return evidenceFrom(line);
  return {
    job: "workflow",
    step: "run",
    excerpt: "A previous run of this commit succeeded.",
    line: null,
  };
}
