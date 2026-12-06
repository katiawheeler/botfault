import { load } from "js-yaml";
import { z } from "zod";
import type { DetectConfig } from "./detect.js";
import type { Policy } from "./policy.js";
import { builtinRuleIds, type CompiledCustomRule } from "./rules.js";
import { ACTION_NAMES, CAUSES, type Cause } from "./types.js";
import { publicError } from "./redact.js";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const DEFAULT_AUTHORS = [
  "Copilot",
  "copilot-swe-agent[bot]",
  "devin-ai-integration[bot]",
  "google-labs-jules[bot]",
];

const DEFAULT_PREFIXES = ["copilot/", "codex/", "claude/", "cursor/", "jules/"];

const DEFAULT_SIGNATURES = ["Generated with Claude Code", "Co-authored-by: Claude"];

const DEFAULT_TRAILERS = ["Generated with Claude Code", "Co-authored-by: Claude"];

const DEFAULT_AGENT_NAMES: Record<string, string[]> = {
  copilot: ["Copilot", "copilot-swe-agent", "copilot/"],
  "claude-code": ["claude/", "Generated with Claude Code", "Co-authored-by: Claude"],
  codex: ["codex/"],
  cursor: ["cursor/"],
  jules: ["jules/", "google-labs-jules"],
  devin: ["devin-ai-integration"],
};

const DEFAULT_POLICIES: Policy[] = [
  {
    when: { cause: "flaky", confidence: ">=0.8" },
    do: ["rerun_failed_jobs"],
    limits: { max_reruns_per_pr: 1 },
  },
  {
    when: { cause: "infra" },
    do: ["rerun_failed_jobs", "comment"],
    limits: { max_reruns_per_pr: 1 },
  },
  {
    when: { cause: "setup" },
    do: ["comment", "escalate"],
  },
  {
    when: { cause: ["missing_context", "code_bug", "dependency"] },
    do: ["comment_with_handback"],
    limits: { max_handbacks_per_pr: 2 },
  },
  {
    when: { cause: ["scope_rejected", "review_rejected", "duplicate", "abandoned"] },
    do: ["label", "summary_only"],
  },
  {
    when: { cause: "unknown" },
    do: ["escalate"],
  },
];

const confidencePredicate = z
  .string()
  .regex(/^(>=|<=|>|<|==|=)\s*((?:0|1)(?:\.\d+)?|\.\d+)$/)
  .refine((value) => {
    const number = Number(value.replace(/^(>=|<=|>|<|==|=)\s*/, ""));
    return number >= 0 && number <= 1;
  }, "confidence must be between 0 and 1");

const policySchema = z.object({
  when: z.object({
    cause: z.union([z.enum(CAUSES), z.array(z.enum(CAUSES)).min(1)]),
    confidence: confidencePredicate.optional(),
  }),
  do: z.array(z.enum(ACTION_NAMES)).min(1),
  limits: z
    .object({
      max_reruns_per_pr: z.number().int().nonnegative().optional(),
      max_handbacks_per_pr: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

const customRuleSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,80}$/),
  match: z.string().min(1).max(200),
  cause: z.enum(CAUSES),
  confidence: z.number().min(0).max(1).optional(),
  subcause: z.string().min(1).max(80).optional(),
});

const configSchema = z.object({
  version: z.literal(1),
  detect: z.object({
    authors: z.array(z.string().min(1)).max(100),
    branch_prefixes: z.array(z.string().min(1)).max(100),
    body_signatures: z.array(z.string().min(1)).max(100),
    commit_trailers: z.array(z.string().min(1)).max(100),
    agent_names: z.record(z.string(), z.array(z.string().min(1))),
  }),
  classify: z.object({
    mode: z.enum(["rules", "rules+llm"]),
    llm: z.object({
      provider: z.enum(["anthropic", "openai", "openai-compatible"]),
      key_env: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
      endpoint: z.url().optional(),
      model: z.string().min(1).max(120).optional(),
      only_for: z.array(z.enum(CAUSES)).min(1),
      max_log_chars: z.number().int().positive().max(100_000),
    }),
    custom_rules: z.array(customRuleSchema).max(50),
  }),
  policies: z.array(policySchema).min(1).max(50),
  escalate: z.object({
    notify: z.array(z.enum(["pr_comment"])).min(1),
    reviewers_from: z.enum(["CODEOWNERS", "none"]),
  }),
  labels: z.object({
    prefix: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9/_-]{0,30}\/?$/),
  }),
  handback: z.object({
    mentions: z.record(z.string(), z.string().max(80)),
    max_per_pr: z.number().int().nonnegative().max(20),
  }),
  budget: z.object({
    max_actions_per_day: z.number().int().positive().max(10_000),
    max_reruns_per_pr: z.number().int().nonnegative().max(20),
    max_handbacks_per_pr: z.number().int().nonnegative().max(20),
  }),
  logs: z.object({
    max_chars: z.number().int().positive().max(200_000),
    context_lines: z.number().int().nonnegative().max(50),
  }),
  scope: z.object({
    large_change_files: z.number().int().positive().max(500),
  }),
});

type ConfigData = z.infer<typeof configSchema>;

export interface BotfaultConfig {
  version: 1;
  detect: DetectConfig;
  classify: {
    mode: "rules" | "rules+llm";
    llm: {
      provider: "anthropic" | "openai" | "openai-compatible";
      key_env: string;
      endpoint?: string;
      model?: string;
      only_for: Cause[];
      max_log_chars: number;
    };
    customRules: CompiledCustomRule[];
  };
  policies: Policy[];
  escalate: {
    notify: "pr_comment"[];
    reviewers_from: "CODEOWNERS" | "none";
  };
  labels: { prefix: string };
  handback: { mentions: Record<string, string>; max_per_pr: number };
  budget: {
    max_actions_per_day: number;
    max_reruns_per_pr: number;
    max_handbacks_per_pr: number;
  };
  logs: { max_chars: number; context_lines: number };
  scope: { large_change_files: number };
}

export function parseConfig(text: string | null | undefined): BotfaultConfig {
  if (text == null || text.trim() === "") return finalize(mergeDefaults({}));
  let raw: unknown;
  try {
    raw = load(text);
  } catch (error) {
    throw new ConfigError(`YAML parse error: ${publicError(error)}`);
  }
  if (raw == null) return finalize(mergeDefaults({}));
  if (!isRecord(raw)) throw new ConfigError("botfault config must be a YAML mapping");
  return finalize(mergeDefaults(raw));
}

export function defaultConfig(): BotfaultConfig {
  return parseConfig(null);
}

function finalize(raw: unknown): BotfaultConfig {
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) throw new ConfigError(formatIssues(parsed.error));
  const data = parsed.data;
  const prefix = data.labels.prefix.endsWith("/") ? data.labels.prefix : `${data.labels.prefix}/`;
  if (prefix.length + "review_rejected".length > 50) {
    throw new ConfigError("labels.prefix is too long for a GitHub label name");
  }
  const customRules = compileCustomRules(data.classify.custom_rules);
  return {
    version: 1,
    detect: data.detect,
    classify: {
      mode: data.classify.mode,
      llm: {
        provider: data.classify.llm.provider,
        key_env: data.classify.llm.key_env,
        ...(data.classify.llm.endpoint ? { endpoint: data.classify.llm.endpoint } : {}),
        ...(data.classify.llm.model ? { model: data.classify.llm.model } : {}),
        only_for: data.classify.llm.only_for,
        max_log_chars: data.classify.llm.max_log_chars,
      },
      customRules,
    },
    policies: data.policies,
    escalate: data.escalate,
    labels: { prefix },
    handback: data.handback,
    budget: data.budget,
    logs: data.logs,
    scope: data.scope,
  };
}

function compileCustomRules(rules: ConfigData["classify"]["custom_rules"]): CompiledCustomRule[] {
  const seen = new Set<string>([...builtinRuleIds, "unknown", "guard-flake-changed-test"]);
  return rules.map((rule) => {
    if (seen.has(rule.id)) throw new ConfigError(`duplicate custom rule id ${rule.id}`);
    seen.add(rule.id);
    return {
      id: rule.id,
      cause: rule.cause,
      confidence: rule.confidence ?? 0.8,
      subcause: rule.subcause ?? null,
      test: compileMatcher(rule.match),
    };
  });
}

function compileMatcher(match: string): (text: string) => boolean {
  if (match.startsWith("/") && match.endsWith("/") && match.length > 2) {
    try {
      const expression = new RegExp(match.slice(1, -1), "i");
      return (text) => expression.test(text);
    } catch {
      throw new ConfigError(`invalid custom rule regex: ${match}`);
    }
  }
  const needle = match.toLowerCase();
  return (text) => text.toLowerCase().includes(needle);
}

function mergeDefaults(raw: Record<string, unknown>): unknown {
  const detect = isRecord(raw.detect) ? raw.detect : {};
  const classify = isRecord(raw.classify) ? raw.classify : {};
  const llm = isRecord(classify.llm) ? classify.llm : {};
  const escalate = isRecord(raw.escalate) ? raw.escalate : {};
  const labels = isRecord(raw.labels) ? raw.labels : {};
  const handback = isRecord(raw.handback) ? raw.handback : {};
  const budget = isRecord(raw.budget) ? raw.budget : {};
  const logs = isRecord(raw.logs) ? raw.logs : {};
  const scope = isRecord(raw.scope) ? raw.scope : {};
  return {
    version: raw.version === "1" ? 1 : (raw.version ?? 1),
    detect: {
      authors: detect.authors ?? DEFAULT_AUTHORS,
      branch_prefixes: detect.branch_prefixes ?? DEFAULT_PREFIXES,
      body_signatures: detect.body_signatures ?? DEFAULT_SIGNATURES,
      commit_trailers: detect.commit_trailers ?? DEFAULT_TRAILERS,
      agent_names: {
        ...DEFAULT_AGENT_NAMES,
        ...(isRecord(detect.agent_names) ? detect.agent_names : {}),
      },
    },
    classify: {
      mode: classify.mode ?? "rules",
      llm: {
        provider: llm.provider ?? "anthropic",
        key_env: llm.key_env ?? "BOTFAULT_LLM_KEY",
        ...(llm.endpoint !== undefined ? { endpoint: llm.endpoint } : {}),
        ...(llm.model !== undefined ? { model: llm.model } : {}),
        only_for: llm.only_for ?? ["unknown"],
        max_log_chars: llm.max_log_chars ?? 12_000,
      },
      custom_rules: classify.custom_rules ?? [],
    },
    policies: raw.policies ?? DEFAULT_POLICIES,
    escalate: {
      notify: escalate.notify ?? ["pr_comment"],
      reviewers_from: escalate.reviewers_from ?? "CODEOWNERS",
    },
    labels: { prefix: labels.prefix ?? "agent-fail/" },
    handback: {
      mentions: {
        copilot: "@copilot",
        ...(isRecord(handback.mentions) ? handback.mentions : {}),
      },
      max_per_pr: handback.max_per_pr ?? 2,
    },
    budget: {
      max_actions_per_day: budget.max_actions_per_day ?? 50,
      max_reruns_per_pr: budget.max_reruns_per_pr ?? 1,
      max_handbacks_per_pr: budget.max_handbacks_per_pr ?? 2,
    },
    logs: {
      max_chars: logs.max_chars ?? 24_000,
      context_lines: logs.context_lines ?? 8,
    },
    scope: { large_change_files: scope.large_change_files ?? 30 },
  };
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
