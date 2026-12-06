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
} from "../src/github-api.js";
import { trustedStickyComment } from "../src/people.js";

export class FakeGitHub implements GitHub {
  owner = "acme";
  name = "api";
  branch = "main";
  files = new Map<string, string>();
  prs = new Map<number, PullRequestInfo>();
  prFiles = new Map<number, string[]>();
  comments = new Map<number, CommentInfo[]>();
  reviews = new Map<number, ReviewInfo[]>();
  reviewComments = new Map<number, CommentInfo[]>();
  jobs = new Map<number, WorkflowJobInfo[]>();
  logs = new Map<number, string>();
  runs = new Map<string, PriorRun[]>();
  checks = new Map<string, CheckInfo[]>();
  shaPulls = new Map<string, number>();
  runsToday: number | null = 0;
  reruns: number[] = [];
  labels: { pr: number; labels: string[] }[] = [];
  createdLabels: string[] = [];
  reviewerCalls: { pr: number; reviewers: string[]; teams: string[] }[] = [];
  commentsComplete = true;
  viewerIdentity: ActorIdentity | null = { login: "github-actions[bot]", type: "Bot" };
  private nextCommentId = 1;

  repo(): { owner: string; repo: string } {
    return { owner: this.owner, repo: this.name };
  }

  async viewer(): Promise<ActorIdentity | null> {
    return this.viewerIdentity;
  }

  async defaultBranch(): Promise<string> {
    return this.branch;
  }

  async getFile(path: string): Promise<string | null> {
    return this.files.get(path) ?? null;
  }

  async getPullRequest(number: number): Promise<PullRequestInfo> {
    const pull = this.prs.get(number);
    if (!pull) throw new Error(`missing pull request ${number}`);
    return pull;
  }

  async listPullRequestFiles(number: number): Promise<string[]> {
    return this.prFiles.get(number) ?? [];
  }

  async listIssueComments(number: number): Promise<CommentListing> {
    return { comments: this.comments.get(number) ?? [], complete: this.commentsComplete };
  }

  async listReviews(number: number): Promise<ReviewInfo[]> {
    return this.reviews.get(number) ?? [];
  }

  async listReviewComments(number: number): Promise<CommentInfo[]> {
    return this.reviewComments.get(number) ?? [];
  }

  async findPullRequestForSha(sha: string): Promise<number | null> {
    return this.shaPulls.get(sha) ?? null;
  }

  async listJobs(runId: number): Promise<WorkflowJobInfo[]> {
    return this.jobs.get(runId) ?? [];
  }

  async downloadJobLogs(jobId: number): Promise<string> {
    const text = this.logs.get(jobId);
    if (text === undefined) throw new Error(`missing logs ${jobId}`);
    return text;
  }

  async listRunsForSha(sha: string): Promise<PriorRun[]> {
    return this.runs.get(sha) ?? [];
  }

  async countWorkflowRunsToday(): Promise<number | null> {
    return this.runsToday;
  }

  async listChecks(sha: string): Promise<CheckInfo[]> {
    return this.checks.get(sha) ?? [];
  }

  async rerunFailedJobs(runId: number): Promise<void> {
    this.reruns.push(runId);
  }

  async createOrUpdateComment(number: number, body: string): Promise<void> {
    const list = this.comments.get(number) ?? [];
    const existing = trustedStickyComment(list, this.viewerIdentity);
    if (existing) {
      existing.body = body;
    } else {
      list.push({
        id: this.nextCommentId,
        userLogin: "github-actions[bot]",
        userType: "Bot",
        body,
      });
      this.nextCommentId += 1;
    }
    this.comments.set(number, list);
  }

  async ensureLabel(name: string): Promise<void> {
    this.createdLabels.push(name);
  }

  async addLabels(number: number, labels: string[]): Promise<void> {
    this.labels.push({ pr: number, labels });
  }

  async requestReviewers(number: number, reviewers: string[], teams: string[]): Promise<void> {
    this.reviewerCalls.push({ pr: number, reviewers, teams });
  }
}

export function agentPull(over: Partial<PullRequestInfo> = {}): PullRequestInfo {
  return {
    number: 412,
    title: "Fix the tests",
    body: "",
    merged: false,
    userLogin: "copilot-swe-agent[bot]",
    userType: "Bot",
    headRef: "copilot/issue-fix",
    headSha: "9f2c1ab",
    baseRef: "main",
    headRepoFullName: "acme/api",
    baseRepoFullName: "acme/api",
    commitMessages: ["Fix the tests"],
    ...over,
  };
}
