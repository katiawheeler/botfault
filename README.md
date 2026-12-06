Why did the bot's PR fail? botfault tells you, then fixes or escalates it.

# botfault

[![CI](https://github.com/katiawheeler/botfault/actions/workflows/ci.yml/badge.svg)](https://github.com/katiawheeler/botfault/actions/workflows/ci.yml)

botfault is a GitHub Action for pull requests opened by coding agents. When CI fails, or the pull request is closed without merging, it names the cause, takes one capped action, and writes a JSON record you can aggregate later.

The fix is a rerun of the failed jobs, or a structured hand-back comment the originating agent can follow. Pushing commits, approving reviews, and merging are outside the action list.

```text
@copilot CI failed on the last commit.
Cause (botfault, rules, 0.82): wrong test runner flags.
Evidence: "Unknown option --runInBand" in job unit, step Run tests.
Do: run tests with the repo's own command (see package.json scripts.test), fix only the failing tests, push to this branch.
Do not: edit CI config, skip or delete tests, change unrelated files.
This is hand-back 1 of 2.
```

## Quickstart

Add `.github/botfault.yml` from this repo, then add a workflow on the default branch. `workflow_run` runs in the default-branch context, so the job never executes code from the pull request.

```yaml
name: agent-ci-triage
on:
  workflow_run:
    workflows: ["CI"]
    types: [completed]
  pull_request:
    types: [closed]

permissions:
  actions: write        # rerun failed jobs
  pull-requests: write  # comment on the pull request
  issues: write         # create agent-fail/* labels the first time
  contents: read        # read config and CODEOWNERS; never push
  checks: read

concurrency:
  group: botfault-pr-${{ github.event.pull_request.number || github.event.workflow_run.pull_requests[0].number || github.run_id }}
  cancel-in-progress: false

jobs:
  triage:
    if: >-
      (github.event_name == 'workflow_run' &&
        (github.event.workflow_run.conclusion == 'failure' ||
         github.event.workflow_run.conclusion == 'timed_out')) ||
      (github.event_name == 'pull_request' &&
        github.event.pull_request.merged == false &&
        github.event.pull_request.head.repo.full_name == github.repository)
    runs-on: ubuntu-latest
    steps:
      - uses: katiawheeler/botfault@v0 # or katiawheeler/botfault@<full commit SHA>
        with:
          config: .github/botfault.yml
          dry-run: true
```

`dry-run` defaults to `true`. The first runs post a sticky comment that describes the verdict. They do not rerun jobs, add labels, mention an agent, or request reviewers. Set `dry-run: false` after the comments look right.

Use `katiawheeler/botfault@<sha>` or `katiawheeler/botfault@v0`. `@v0` does not exist until a release tag is published. Until then, pin the full commit SHA. Do not use a local `uses: ./` in another repository.

The workflow's `workflows` list must match the `name:` of the CI workflow you want to watch. A pull request that is not from an agent ends the job without a comment.

## How it decides

```mermaid
flowchart LR
  T[Trigger: workflow_run / PR closed] --> D{Agent PR?}
  D -- no --> X[Exit]
  D -- yes --> L[Collect logs + metadata]
  L --> R[Rules classifier]
  R -- unknown --> M[Optional LLM, BYO key]
  R --> P[Policy engine]
  M --> P
  P --> A1[Rerun failed jobs]
  P --> A2[Comment / hand back to agent]
  P --> A3[Escalate to human]
  P --> O[Labels + JSON + job summary]
```

1. **Detect.** First match wins: author login, branch prefix, pull request body, then commit trailer. The lists live in config.
2. **Collect.** Failed job logs come from the Actions API. The action strips ANSI, redacts tokens, and trims to the failing region. It also reads the pull request diff stat, comments, reviews, and earlier runs of the same commit.
3. **Classify.** Ordered rules assign one of eleven causes. A custom rule in config is checked first. A flake label is dropped when a changed file is the failing test, because calling a real bug flaky is the expensive mistake.
4. **Optional model.** With `classify.mode: rules+llm` and a key in the configured environment variable, a model may suggest a cause for `unknown` only. The suggestion is stored beside the rule verdict. The recorded `cause` stays the rule verdict, and the policy uses that verdict.
5. **Act.** The first matching policy wins. Caps come from the sticky comment on the pull request, so there is no database. The action list is `rerun_failed_jobs`, `comment`, `comment_with_handback`, `label`, `escalate`, and `summary_only`.

Live runs also add `agent-fail/<cause>` so the pull request can be filtered. Dry-run describes that label and does not create it.

## Configuration

The example file is [`.github/botfault.yml`](.github/botfault.yml). A JSON Schema for editors is [`schema/botfault.config.schema.json`](schema/botfault.config.schema.json). The action loads the file from the default branch through the API. A checkout of the pull request cannot change policy.

| Key | Meaning |
| --- | --- |
| `version` | `1` |
| `detect.authors` | GitHub logins, compared case-insensitively |
| `detect.branch_prefixes` | Prefix match on the head branch |
| `detect.body_signatures` | Substring of the pull request body, or of a commit message when the body does not contain it |
| `detect.commit_trailers` | Substring of commit messages or the body |
| `detect.agent_names` | Display name for a matched signal. Used for the record and for `handback.mentions` |
| `classify.mode` | `rules` (default) or `rules+llm` |
| `classify.llm.provider` | `anthropic`, `openai`, or `openai-compatible` |
| `classify.llm.key_env` | Environment variable that holds the key. The default is `BOTFAULT_LLM_KEY`. The key is never written to logs |
| `classify.llm.endpoint` | Base URL for `openai-compatible` |
| `classify.llm.model` | Overrides the default model |
| `classify.llm.only_for` | Documented as `[unknown]`. The model is consulted only when the rule cause is `unknown` and this list includes `unknown` |
| `classify.llm.max_log_chars` | Cap on the excerpt sent to the model. Default `12000` |
| `classify.custom_rules` | `{ id, match, cause, confidence?, subcause? }`. `match` is a case-insensitive substring, or a `/regex/` |
| `policies` | First match wins. `when.cause` is one cause or a list. `when.confidence` is a comparison such as `>=0.8` |
| `policies[].do` | Actions from the closed list above |
| `policies[].limits` | `max_reruns_per_pr`, `max_handbacks_per_pr` |
| `escalate.notify` | `pr_comment` in v0.1 |
| `escalate.reviewers_from` | `CODEOWNERS` or `none` |
| `labels.prefix` | Default `agent-fail/` |
| `handback.mentions` | Map of agent name to a single `@user` or `@org/team`. Empty means no mention |
| `handback.max_per_pr` | Default `2`. The next failure escalates |
| `budget.max_actions_per_day` | Cap on botfault workflow runs per UTC day. Default `50` |
| `budget.max_reruns_per_pr` | Used when a policy omits its own rerun limit. Default `1` |
| `logs.max_chars` | Characters of failing log kept for classification and evidence. The model excerpt uses `classify.llm.max_log_chars` |
| `scope.large_change_files` | Closed pull requests that touch at least this many files can be `scope_rejected`. Default `30` |

Default policies:

| Cause | Action |
| --- | --- |
| `flaky` at confidence `>= 0.8` | Rerun failed jobs, once per pull request |
| `infra` | Rerun once and comment |
| `setup` | Comment and escalate |
| `missing_context`, `code_bug`, `dependency` | Hand back, at most twice, then escalate |
| `scope_rejected`, `review_rejected`, `duplicate`, `abandoned` | Label. The job summary carries the explanation |
| `unknown` | Escalate: one comment, and reviewers from CODEOWNERS when that file exists |

A hand-back is built from a fixed template plus quoted evidence. Model text is never copied into it.

### Causes

| Cause | Meaning | Typical signal |
| --- | --- | --- |
| `flaky` | The same commit has passed, or the log shows a retry that passed | Green run on the same SHA, "passed on retry", "marked as flaky" |
| `infra` | Runner or network | OOM, runner shutdown, `ECONNRESET`, DNS, 502/503/504, rate limit |
| `setup` | The workflow environment blocked the job | Missing system tool, secret unavailable, workflow waiting for approval |
| `missing_context` | The agent missed a repo convention | Jest flags under Vitest, missing npm script, missing ESLint config, stale generated files |
| `dependency` | Manifest or lockfile | `ERESOLVE`, missing package after a lockfile change |
| `code_bug` | The change is wrong | Assertion failure, compile error, missing relative import |
| `scope_rejected` | Closed unmerged, change too big or unwanted | Many files, or a human comment about scope |
| `review_rejected` | A reviewer wanted a different approach | `CHANGES_REQUESTED` or a human review comment |
| `duplicate` | Another pull request does the same work | "Duplicate of #123" |
| `abandoned` | Closed with no human interaction | Stale-bot close, or no reviews and no human comments |
| `unknown` | No rule matched | Escalate |

## Output

One JSON object per pull request, schema `botfault/v1`. The shape is in [`schema/botfault.record.schema.json`](schema/botfault.record.schema.json). Fields already in the schema stay compatible; new fields may be added.

The action uploads `botfault-record` with `botfault-record-pr-<number>.json`, writes the same explanation to the job summary, and sets outputs `cause`, `action`, `agent`, and `record`.

```json
{
  "schema": "botfault/v1",
  "repo": "acme/api",
  "pr": 412,
  "head_sha": "9f2c1ab",
  "run_id": 1234567890,
  "event": "ci_failed",
  "agent": { "name": "copilot", "detected_by": "author", "task_hint": "issue-fix" },
  "cause": "missing_context",
  "subcause": "test_command_unknown",
  "confidence": 0.82,
  "classifier": "rules",
  "rule_id": "ctx-wrong-runner",
  "evidence": [
    { "job": "unit", "step": "Run tests", "excerpt": "error: Unknown option --runInBand (vitest)", "line": 3 }
  ],
  "history": { "attempt": 1, "reruns_used": 0, "handbacks_used": 0 },
  "action": { "taken": "comment_with_handback", "dry_run": false },
  "explanation": "Agent used Jest flags; this repo runs Vitest. Test command is not in AGENTS.md.",
  "suggested_repo_fix": "Add the test command to AGENTS.md.",
  "ts": "2026-12-06T15:34:00Z"
}
```

`classifier` is always `rules`, because that is the verdict. When a model was consulted, `llm_consulted` is true and `llm_suggestion` holds `{ cause, explanation, provider }` or `null` if the request failed. `action.planned`, `action.performed`, `action.notes`, and `action.skipped_reason` are extra fields.

History for the caps is the HTML comment `<!-- botfault:history {...} -->` inside the sticky comment `<!-- botfault:sticky -->`. The action updates that comment in place and ignores it when it reads the pull request.

## Safety

| Guarantee | How |
| --- | --- |
| No push and no merge | Those API calls are not in the action. Workflow `contents` is `read`. |
| Minimal token | `actions: write` reruns failed jobs. `pull-requests: write` comments and requests reviewers. `issues: write` creates a missing label. `checks: read` sees waiting checks. |
| No pull request code | This repository's workflow checks out the default branch only (`persist-credentials: false`), then runs `uses: ./`. Other repositories pin `katiawheeler/botfault@<sha or v0>`. Config is loaded from the default branch. |
| Logs are untrusted | Excerpts are trimmed, redacted, and quoted. The model prompt wraps them in `<untrusted_log>` and sends no tools. Hand-back text is a template. |
| Caps | One rerun of a given run, a per-pull-request rerun cap, and two hand-backs by default. The next failure escalates. |
| Daily budget | Count of this workflow's runs for the UTC day. Above the cap, reruns and hand-backs stop. |
| Stale head | If the pull request head moved after the failed run, the action writes a record and skips comments, labels, and reruns. |
| Dry-run | Default. One sticky comment, no mentions, no labels, no reruns, no reviewer requests. |
| Forks | Failed jobs on a fork are not rerun. The token from a fork cannot rerun them reliably. |
| Loop guard | The action ignores its own sticky comment. It also ignores a workflow named `agent-ci-triage`. |
| Secrets | The model key is read from the environment and is not logged. A redaction pass runs on log text and on error messages. |

## Try it on a test repository

1. Copy `.github/botfault.yml` and the workflow above into a repository you can break on purpose.
2. Point `uses:` at `katiawheeler/botfault@<sha or v0>`. This repository is private, so another repository can run the action when GitHub's private-action access allows it. This repository's own workflow checks out the default branch and uses `uses: ./`, so it does not run the action from the pull request.
3. Leave `dry-run: true`.
4. Add a workflow named `CI` that fails on a pull request.
5. Open a pull request from a branch such as `copilot/try-botfault`, or with an author in `detect.authors`.
6. When CI finishes, the triage job posts one dry-run comment and uploads the `botfault-record` artifact. The job summary shows the cause and the evidence.

A closed, unmerged agent pull request from this repository is labelled only when `dry-run` is `false`. With `dry-run: true`, the job posts a comment and does not add a label. The `pull_request` trigger skips forks, because the default token cannot write on them. A failed fork workflow is still triaged by `workflow_run`.

## Development

Node 20 or newer.

```bash
npm ci
npm test
npm run lint
npm run typecheck
npm run build
```

`npm run build` writes `dist/` with `@vercel/ncc`. Commit `dist/` with the source. CI runs lint, typecheck, tests, and fails if `dist/` is stale.

Rules are easier to add with a fixture in `test/fixtures/` and a case in `test/classify.test.ts`. A repo-specific pattern can also be a `custom_rules` entry, which does not require a release.

## Unverified on purpose

These are the guesses v0.1 ships with. Each one is config, except where noted.

- Author logins, branch prefixes, and body signatures in the example config are starting points, not a census of live agents.
- A comment posted with `GITHUB_TOKEN` may not wake every agent. The default mention is `@copilot` only. Set `handback.mentions` after you watch a real hand-back.
- Some agents require a maintainer to approve the first workflow run. That shows up as a missing check rather than a red one, and this action only runs after a completed failure or a close. A failed run with no logs and a waiting check is classified as `setup`.
- `missing_context` uses log patterns. It does not read `AGENTS.md` or `CLAUDE.md`.
- Caps and the daily budget are stored in the sticky comment and in workflow-run counts. There is no data branch and no CLI in v0.1.
- The license is MIT.

## License

[MIT](LICENSE) © Katia Wheeler
