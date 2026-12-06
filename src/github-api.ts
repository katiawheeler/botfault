export interface PullRequestInfo {
  number: number;
  title: string;
  body: string;
  merged: boolean;
  userLogin: string;
  userType: string;
  headRef: string;
  headSha: string;
  baseRef: string;
  headRepoFullName: string;
  baseRepoFullName: string;
  commitMessages: string[];
}

export interface WorkflowJobInfo {
  id: number;
  name: string;
  conclusion: string | null;
  steps: { name: string; conclusion: string | null }[];
}

export interface PriorRun {
  id: number;
  name: string;
  headSha: string;
  conclusion: string | null;
}

export interface CommentInfo {
  id: number;
  userLogin: string;
  userType: string;
  body: string;
}

export interface ActorIdentity {
  login: string;
  type: string;
}

export interface CommentListing {
  comments: CommentInfo[];
  complete: boolean;
}

export interface ReviewInfo {
  userLogin: string;
  userType: string;
  state: string;
  body: string;
}

export interface CheckInfo {
  name: string;
  conclusion: string | null;
  status: string | null;
}

export interface GitHub {
  repo(): { owner: string; repo: string };
  viewer(): Promise<ActorIdentity | null>;
  defaultBranch(): Promise<string>;
  getFile(path: string, ref: string): Promise<string | null>;
  getPullRequest(number: number): Promise<PullRequestInfo>;
  listPullRequestFiles(number: number): Promise<string[]>;
  listIssueComments(number: number): Promise<CommentListing>;
  listReviews(number: number): Promise<ReviewInfo[]>;
  listReviewComments(number: number): Promise<CommentInfo[]>;
  findPullRequestForSha(sha: string): Promise<number | null>;
  listJobs(runId: number): Promise<WorkflowJobInfo[]>;
  downloadJobLogs(jobId: number): Promise<string>;
  listRunsForSha(sha: string): Promise<PriorRun[]>;
  countWorkflowRunsToday(workflowFile: string, day: string): Promise<number | null>;
  listChecks(sha: string): Promise<CheckInfo[]>;
  rerunFailedJobs(runId: number): Promise<void>;
  createOrUpdateComment(number: number, body: string): Promise<void>;
  ensureLabel(name: string, color: string, description: string): Promise<void>;
  addLabels(number: number, labels: string[]): Promise<void>;
  requestReviewers(number: number, reviewers: string[], teams: string[]): Promise<void>;
}
