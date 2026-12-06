import { DefaultArtifactClient } from "@actions/artifact";
import * as core from "@actions/core";
import * as github from "@actions/github";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { workflowFileFromEnv } from "./event.js";
import { ActionGitHub } from "./octokit-github.js";
import { redactText } from "./redact.js";
import { runBotfault } from "./run.js";

async function main(): Promise<void> {
  const token = core.getInput("github-token") || process.env.GITHUB_TOKEN || "";
  if (!token) {
    core.setFailed("github-token is required");
    return;
  }
  const dryRun = parseBool(core.getInput("dry-run"), true);
  const configPath = core.getInput("config") || ".github/botfault.yml";
  const client = new ActionGitHub(github.getOctokit(token), github.context.repo.owner, github.context.repo.repo);
  const result = await runBotfault({
    eventName: github.context.eventName,
    payload: github.context.payload,
    dryRun,
    configPath,
    workflowFile: workflowFileFromEnv(process.env),
    github: client,
    env: process.env,
    log: (message) => core.info(redactText(message)),
    warn: (message) => core.warning(redactText(message)),
    writeSummary: async (markdown) => {
      core.summary.addRaw(markdown);
      await core.summary.write();
    },
    uploadRecords: async (files) => {
      const dir = join(process.env.RUNNER_TEMP || tmpdir(), "botfault");
      await mkdir(dir, { recursive: true });
      const paths: string[] = [];
      for (const file of files) {
        const path = join(dir, file.name);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, file.body, "utf8");
        paths.push(path);
      }
      const artifact = new DefaultArtifactClient();
      await artifact.uploadArtifact("botfault-record", paths, dir, { retentionDays: 90 });
    },
  });

  core.setOutput("cause", result.outputs.cause);
  core.setOutput("action", result.outputs.action);
  core.setOutput("agent", result.outputs.agent);
  const first = result.records[0];
  if (first) core.setOutput("record", JSON.stringify(first));
  for (const warning of result.warnings) core.warning(redactText(warning));
  if (result.errors.length > 0) core.setFailed(result.errors.map((error) => redactText(error)).join("; "));
}

function parseBool(value: string, fallback: boolean): boolean {
  const normalized = value.trim().toLowerCase();
  if (normalized === "") return fallback;
  if (normalized === "true" || normalized === "1" || normalized === "yes") return true;
  if (normalized === "false" || normalized === "0" || normalized === "no") return false;
  return fallback;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  core.setFailed(redactText(message));
});
