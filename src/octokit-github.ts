import { getOctokit } from "@actions/github";
import { trustedStickyComment } from "./people.js";
import type {
  ActorIdentity,
  CheckInfo,
  CommentInfo,
  CommentListing,
  GitHub,
  PriorRun,
  PullRequestInfo,
  ReviewInfo,
  WorkflowJobInfo,
} from "./github-api.js";

export type Octokit = ReturnType<typeof getOctokit>;

export class ActionGitHub implements GitHub {
  private branch: string | null = null;
  private actor: ActorIdentity | null | undefined;

  constructor(
    private readonly octokit: Octokit,
    private readonly owner: string,
    private readonly name: string,
  ) {}

  repo(): { owner: string; repo: string } {
    return { owner: this.owner, repo: this.name };
  }

  async viewer(): Promise<ActorIdentity | null> {
    if (this.actor !== undefined) return this.actor;
    try {
      const response = await this.octokit.rest.users.getAuthenticated();
      this.actor = { login: response.data.login, type: response.data.type ?? "User" };
    } catch {
      this.actor = null;
    }
    return this.actor;
  }

  async defaultBranch(): Promise<string> {
    if (this.branch) return this.branch;
    const response = await this.octokit.rest.repos.get({ owner: this.owner, repo: this.name });
    this.branch = response.data.default_branch;
    return this.branch;
  }

  async getFile(path: string, ref: string): Promise<string | null> {
    try {
      const response = await this.octokit.rest.repos.getContent({
        owner: this.owner,
        repo: this.name,
        path,
        ref,
      });
      const data = response.data;
      if (Array.isArray(data) || data.type !== "file" || !("content" in data)) return null;
      return Buffer.from(data.content, "base64").toString("utf8");
    } catch (error) {
      if (statusOf(error) === 404) return null;
      throw error;
    }
  }

  async getPullRequest(number: number): Promise<PullRequestInfo> {
    const response = await this.octokit.rest.pulls.get({
      owner: this.owner,
      repo: this.name,
      pull_number: number,
    });
    const commits = await this.collectPages((page) =>
      this.octokit.rest.pulls
        .listCommits({
          owner: this.owner,
          repo: this.name,
          pull_number: number,
          per_page: 100,
          page,
        })
        .then((response) => response.data),
    );
    const pull = response.data;
    return {
      number: pull.number,
      title: pull.title,
      body: pull.body ?? "",
      merged: Boolean(pull.merged),
      userLogin: pull.user?.login ?? "",
      userType: pull.user?.type ?? "User",
      headRef: pull.head.ref,
      headSha: pull.head.sha,
      baseRef: pull.base.ref,
      headRepoFullName: pull.head.repo?.full_name ?? "",
      baseRepoFullName: pull.base.repo?.full_name ?? `${this.owner}/${this.name}`,
      commitMessages: commits.items.map((commit) => commit.commit.message),
    };
  }

  async listPullRequestFiles(number: number): Promise<string[]> {
    const pages = await this.collectPages((page) =>
      this.octokit.rest.pulls
        .listFiles({
          owner: this.owner,
          repo: this.name,
          pull_number: number,
          per_page: 100,
          page,
        })
        .then((response) => response.data),
    );
    return pages.items.map((file) => file.filename);
  }

  async listIssueComments(number: number): Promise<CommentListing> {
    const pages = await this.collectPages((page) =>
      this.octokit.rest.issues
        .listComments({
          owner: this.owner,
          repo: this.name,
          issue_number: number,
          per_page: 100,
          page,
        })
        .then((response) => response.data),
      30,
    );
    return {
      complete: pages.complete,
      comments: pages.items.map((comment) => ({
        id: comment.id,
        userLogin: comment.user?.login ?? "",
        userType: comment.user?.type ?? "User",
        body: comment.body ?? "",
      })),
    };
  }

  async listReviews(number: number): Promise<ReviewInfo[]> {
    const response = await this.octokit.rest.pulls.listReviews({
      owner: this.owner,
      repo: this.name,
      pull_number: number,
      per_page: 100,
    });
    return response.data.map((review) => ({
      userLogin: review.user?.login ?? "",
      userType: review.user?.type ?? "User",
      state: review.state,
      body: review.body ?? "",
    }));
  }

  async listReviewComments(number: number): Promise<CommentInfo[]> {
    const response = await this.octokit.rest.pulls.listReviewComments({
      owner: this.owner,
      repo: this.name,
      pull_number: number,
      per_page: 100,
    });
    return response.data.map((comment) => ({
      id: comment.id,
      userLogin: comment.user?.login ?? "",
      userType: comment.user?.type ?? "User",
      body: comment.body ?? "",
    }));
  }

  async findPullRequestForSha(sha: string): Promise<number | null> {
    const response = await this.octokit.rest.repos.listPullRequestsAssociatedWithCommit({
      owner: this.owner,
      repo: this.name,
      commit_sha: sha,
    });
    const open = response.data.find((pull) => pull.state === "open");
    return (open ?? response.data[0])?.number ?? null;
  }

  async listJobs(runId: number): Promise<WorkflowJobInfo[]> {
    const jobs: WorkflowJobInfo[] = [];
    for (let page = 1; page <= 5; page += 1) {
      const response = await this.octokit.rest.actions.listJobsForWorkflowRun({
        owner: this.owner,
        repo: this.name,
        run_id: runId,
        per_page: 100,
        page,
        filter: "latest",
      });
      jobs.push(
        ...response.data.jobs.map((job) => ({
          id: job.id,
          name: job.name,
          conclusion: job.conclusion,
          steps: (job.steps ?? []).map((step) => ({
            name: step.name,
            conclusion: step.conclusion,
          })),
        })),
      );
      if (response.data.jobs.length < 100) break;
    }
    return jobs;
  }

  async downloadJobLogs(jobId: number): Promise<string> {
    const response = await this.octokit.request("GET /repos/{owner}/{repo}/actions/jobs/{job_id}/logs", {
      owner: this.owner,
      repo: this.name,
      job_id: jobId,
    });
    const text = bodyToText(response.data);
    if (text.trim()) return text;
    const location = headerValue(response.headers, "location");
    if (!location) return text;
    const downloaded = await fetch(location);
    if (!downloaded.ok) throw new Error(`log download failed with status ${downloaded.status}`);
    return downloaded.text();
  }

  async listRunsForSha(sha: string): Promise<PriorRun[]> {
    const response = await this.octokit.rest.actions.listWorkflowRunsForRepo({
      owner: this.owner,
      repo: this.name,
      head_sha: sha,
      per_page: 30,
    });
    return response.data.workflow_runs.map((run) => ({
      id: run.id,
      name: run.name ?? "",
      headSha: run.head_sha,
      conclusion: run.conclusion,
    }));
  }

  async countWorkflowRunsToday(workflowFile: string, day: string): Promise<number | null> {
    const response = await this.octokit.rest.actions.listWorkflowRuns({
      owner: this.owner,
      repo: this.name,
      workflow_id: workflowFile,
      created: `${day}..${day}`,
      per_page: 1,
    });
    return response.data.total_count;
  }

  async listChecks(sha: string): Promise<CheckInfo[]> {
    try {
      const response = await this.octokit.rest.checks.listForRef({
        owner: this.owner,
        repo: this.name,
        ref: sha,
        per_page: 100,
      });
      return response.data.check_runs.map((check) => ({
        name: check.name,
        conclusion: check.conclusion,
        status: check.status,
      }));
    } catch (error) {
      if (statusOf(error) === 403 || statusOf(error) === 404) return [];
      throw error;
    }
  }

  async rerunFailedJobs(runId: number): Promise<void> {
    await this.octokit.rest.actions.reRunWorkflowFailedJobs({
      owner: this.owner,
      repo: this.name,
      run_id: runId,
    });
  }

  async createOrUpdateComment(number: number, body: string): Promise<void> {
    const listing = await this.listIssueComments(number);
    const existing = trustedStickyComment(listing.comments, await this.viewer());
    if (!existing && !listing.complete) {
      throw new Error("comment history is incomplete, so a new sticky comment was not created");
    }
    if (existing) {
      await this.octokit.rest.issues.updateComment({
        owner: this.owner,
        repo: this.name,
        comment_id: existing.id,
        body,
      });
      return;
    }
    await this.octokit.rest.issues.createComment({
      owner: this.owner,
      repo: this.name,
      issue_number: number,
      body,
    });
  }

  async ensureLabel(name: string, color: string, description: string): Promise<void> {
    try {
      await this.octokit.rest.issues.createLabel({
        owner: this.owner,
        repo: this.name,
        name,
        color,
        description,
      });
    } catch (error) {
      if (statusOf(error) === 422) return;
      throw error;
    }
  }

  async addLabels(number: number, labels: string[]): Promise<void> {
    await this.octokit.rest.issues.addLabels({
      owner: this.owner,
      repo: this.name,
      issue_number: number,
      labels,
    });
  }

  async requestReviewers(number: number, reviewers: string[], teams: string[]): Promise<void> {
    if (reviewers.length === 0 && teams.length === 0) return;
    await this.octokit.rest.pulls.requestReviewers({
      owner: this.owner,
      repo: this.name,
      pull_number: number,
      reviewers,
      team_reviewers: teams,
    });
  }

  private async collectPages<T>(
    load: (page: number) => Promise<T[]>,
    maxPages = 10,
  ): Promise<{ items: T[]; complete: boolean }> {
    const items: T[] = [];
    for (let page = 1; page <= maxPages; page += 1) {
      const batch = await load(page);
      items.push(...batch);
      if (batch.length < 100) return { items, complete: true };
    }
    return { items, complete: false };
  }
}

function statusOf(error: unknown): number | null {
  if (typeof error === "object" && error && "status" in error) {
    const status = (error as { status: unknown }).status;
    if (typeof status === "number") return status;
  }
  return null;
}

function bodyToText(data: unknown): string {
  if (typeof data === "string") return data;
  if (data instanceof Uint8Array) return Buffer.from(data).toString("utf8");
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(data)) return data.toString("utf8");
  return "";
}

function headerValue(headers: Record<string, unknown> | undefined, name: string): string | null {
  if (!headers) return null;
  const value = headers[name] ?? headers[name.toLowerCase()];
  return typeof value === "string" ? value : null;
}
