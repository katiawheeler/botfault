import type { AgentInfo, DetectedBy } from "./types.js";

export interface DetectConfig {
  authors: string[];
  branch_prefixes: string[];
  body_signatures: string[];
  commit_trailers: string[];
  agent_names: Record<string, string[]>;
}

export interface DetectInput {
  authorLogin: string;
  branch: string;
  body: string;
  commitMessages: string[];
}

interface Signal {
  detectedBy: DetectedBy;
  signal: string;
}

export function detectAgent(input: DetectInput, detect: DetectConfig): AgentInfo | null {
  const signal = firstSignal(input, detect);
  if (!signal) return null;
  return {
    name: agentName(signal.signal, detect.agent_names),
    detected_by: signal.detectedBy,
    task_hint: taskHint(input.branch, detect.branch_prefixes),
  };
}

function firstSignal(input: DetectInput, detect: DetectConfig): Signal | null {
  const author = input.authorLogin.toLowerCase();
  for (const candidate of detect.authors) {
    if (author === candidate.toLowerCase()) {
      return { detectedBy: "author", signal: candidate };
    }
  }
  const branch = input.branch.toLowerCase();
  for (const prefix of detect.branch_prefixes) {
    if (branch.startsWith(prefix.toLowerCase())) {
      return { detectedBy: "branch_prefix", signal: prefix };
    }
  }
  const body = input.body.toLowerCase();
  for (const signature of detect.body_signatures) {
    if (body.includes(signature.toLowerCase())) {
      return { detectedBy: "body_signature", signal: signature };
    }
  }
  const commits = input.commitMessages.join("\n").toLowerCase();
  for (const signature of detect.body_signatures) {
    if (commits.includes(signature.toLowerCase())) {
      return { detectedBy: "commit_trailer", signal: signature };
    }
  }
  for (const trailer of detect.commit_trailers) {
    if (commits.includes(trailer.toLowerCase()) || body.includes(trailer.toLowerCase())) {
      const detectedBy: DetectedBy = commits.includes(trailer.toLowerCase())
        ? "commit_trailer"
        : "body_signature";
      return { detectedBy, signal: trailer };
    }
  }
  return null;
}

export function agentName(signal: string, agentNames: Record<string, string[]>): string {
  const needle = signal.toLowerCase();
  for (const [name, patterns] of Object.entries(agentNames)) {
    for (const pattern of patterns) {
      const hay = pattern.toLowerCase();
      if (needle.includes(hay) || hay.includes(needle)) return name;
    }
  }
  return signal
    .replace(/\[bot\]$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function taskHint(branch: string, prefixes: readonly string[]): string | null {
  const lower = branch.toLowerCase();
  for (const prefix of prefixes) {
    const needle = prefix.toLowerCase();
    if (!lower.startsWith(needle)) continue;
    const rest = branch.slice(prefix.length).split("/")[0] ?? "";
    const hint = rest.replace(/[-_]\d+$/, "").replace(/^-|-$/g, "");
    if (!hint) return null;
    return hint.slice(0, 60);
  }
  return null;
}
