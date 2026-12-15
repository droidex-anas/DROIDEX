// Shared VCS types for the Electron Git and GitHub modules.
// No imports here (only a const tuple + type declarations) so both the desktop
// bridge typing and the frontend helpers can depend on it without a cycle.

export type DiffStatMode = 'worktree' | 'branch' | 'uncommitted';

// Canonical list of review scopes the Review tab can request. `DiffScope` is
// derived from it and the store validates persisted values against it, so this
// tuple is the single source of truth. electron/gitDiff.cjs keeps a hand-synced
// mirror (REVIEW_SCOPES) because it can't import this module across the process
// boundary.
export const DIFF_SCOPES = [
  'unstaged',
  'staged',
  'uncommitted',
  'commit',
  'branch',
  'worktree',
  'last_turn',
] as const;

export type DiffScope = (typeof DIFF_SCOPES)[number];

export type DiffFileStatus =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'type'
  | 'untracked';

export interface DiffFile {
  path: string;
  status: DiffFileStatus;
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface DiffFileList {
  mode: DiffScope;
  base: string | null;
  // `oldPath` is the rename or copy source; a per-file patch request passes it back.
  files: (DiffFile & { oldPath: string | null; fingerprint: string; diskFingerprint: string })[];
}

export interface FileDiffOptions {
  mode: DiffScope;
  path: string;
  oldPath: string | null;
  ignoreWhitespace?: boolean;
  appSessionId?: string;
  since?: string;
}

/** What a scope is read against: the session whose last turn it covers, or for the
 *  worktree scope the commit to count from instead of the default branch. */
export interface DiffBasis {
  appSessionId?: string;
  since?: string;
}

export interface FileDiffResult {
  path: string | null;
  diff: string;
  binary: boolean;
  failed?: true;
}

export interface GitEnvironment {
  isRepo: boolean;
  repoRoot?: string | null;
  worktreePath?: string | null;
  isLinkedWorktree?: boolean;
  branch?: string | null;
  detached?: boolean;
  head?: string | null;
  upstream?: string | null;
  base?: string | null;
  baseKind?: 'local' | 'remote' | null;
  ahead?: number;
  behind?: number;
  defaultBranch?: string | null;
  defaultRef?: string | null;
  remotes?: string[];
  remoteUrl?: string | null;
  isGitHub?: boolean;
}

interface GitBranch {
  name: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  current: boolean;
  merged?: boolean;
  committerDate: number;
  subject: string;
}

export interface GitBranchList {
  current: string | null;
  detached: boolean;
  local: GitBranch[];
  remote: { name: string }[];
}

export interface GitWorktree {
  path: string | null;
  head: string | null;
  branch: string | null;
  bare: boolean;
  detached: boolean;
  locked: boolean;
  isMain: boolean;
  isCurrent: boolean;
  // Written inside the Git metadata of detached chat worktrees DROIDEX creates;
  // automatic cleanup never infers ownership from the directory shape alone.
  droidexTemporary?: boolean;
  droidexTemporaryCreatedAt?: number;
}

export interface GitDiffStat {
  mode: DiffStatMode;
  base: string | null;
  additions: number;
  deletions: number;
  files: number;
}

// Live deletion-time proof for a temporary worktree. Git status excludes
// ignored files, so they carry a separate classification: conventional build or
// dependency output is disposable, while unknown ignored files may be user data.
export interface GitWorktreeCleanupSafety {
  clean: boolean;
  integrated: boolean;
  ignoredFiles: 'none' | 'disposable' | 'unsafe' | 'unknown';
}

export interface GitActionResult {
  ok: boolean;
  reason?: string;
  message?: string;
  environment?: GitEnvironment;
  path?: string;
  branch?: string;
  branchDeleted?: boolean;
  head?: string | null;
  output?: string;
}

export interface CreateBranchOptions {
  name: string;
  base?: string;
  checkout?: boolean;
}

export type CreateWorktreeOptions =
  | {
      branch: string;
      base?: string;
      newBranch?: boolean;
      location?: string;
      detached?: false;
    }
  | {
      detached: true;
      base: string;
      name: string;
    };

export interface CommitOptions {
  message: string;
  all?: boolean;
}

export interface PushOptions {
  remote?: string;
  branch?: string;
  setUpstream?: boolean;
  force?: boolean;
}

interface PullRequestReviewRef {
  author: string;
  state: string;
}

// The pull request's check rollup folded to one state; null when it has no
// checks (or the list did not report them).
export type PrChecksRollup = 'pass' | 'fail' | 'pending';

export interface PullRequest {
  number: number;
  title: string;
  state: string;
  url: string;
  isDraft: boolean;
  headRefName: string | null;
  baseRefName: string | null;
  mergeable: string | null;
  reviewDecision: string | null;
  additions: number;
  deletions: number;
  changedFiles: number;
  createdAt: string | null;
  updatedAt: string | null;
  author: string | null;
  reviewRequests: string[];
  reviews: PullRequestReviewRef[];
  checks?: PrChecksRollup | null;
}

export interface PullRequestListResult {
  ok: boolean;
  reason?: string;
  message?: string;
  viewerLogin: string | null;
  prs: PullRequest[];
}

// One commit on the pull request's head branch. `author` is the GitHub login
// when the commit author is a linked account, otherwise the git author name.
export interface PrCommit {
  oid: string;
  headline: string;
  committedDate: string | null;
  author: string | null;
}

export interface PullRequestDetail extends PullRequest {
  body: string;
  commits: PrCommit[];
}

export type PrMergeMethod = 'merge' | 'squash' | 'rebase';

export interface PrMergeResult {
  ok: boolean;
  reason?: string;
  message?: string;
}

export interface PullRequestViewResult {
  ok: boolean;
  reason?: string;
  message?: string;
  pr: PullRequestDetail | null;
}

export interface PullRequestDiffResult {
  ok: boolean;
  reason?: string;
  message?: string;
  diff: string;
}

// `ok: false` means the lookup itself failed (gh missing, network, auth), not
// that no PR exists; callers should keep any PR they already know about.
export interface DetectPrResult {
  ok: boolean;
  reason?: string;
  message?: string;
  pr: PullRequest | null;
}

// gh's documented buckets, but the backend falls back to the raw check state
// when gh omits the bucket, so other strings are possible at runtime. The
// `string & {}` arm keeps the literals suggested without collapsing the union
// to plain string.
type PrCheckBucket = 'pass' | 'fail' | 'pending' | 'skipping' | 'cancel' | (string & {});

export interface PrCheck {
  name: string;
  workflow: string | null;
  bucket: PrCheckBucket;
  state: string;
  description: string;
  link: string | null;
  startedAt: string | null;
  completedAt: string | null;
}

export interface PrChecksResult {
  ok: boolean;
  reason?: string;
  message?: string;
  checks: PrCheck[];
}

export interface PrComment {
  id: string;
  kind: 'comment' | 'review' | 'inline';
  author: string;
  body: string;
  createdAt: string | null;
  url: string | null;
  state: string | null;
  reactions: PrReaction[];
  path?: string | null;
  line?: number | null;
  diffHunk?: string | null;
  // Which side of the diff an inline comment is on; LEFT lines are numbered
  // in the old file. Absent on threads from before the field existed.
  side?: 'LEFT' | 'RIGHT' | null;
  // Review-thread verdict; only inline comments belong to a thread.
  resolved?: boolean;
  outdated?: boolean;
  resolvedBy?: string | null;
}

interface PrReaction {
  content: string;
  count: number;
}

export interface PrCommentsResult {
  ok: boolean;
  partial?: boolean;
  reason?: string;
  message?: string;
  comments: PrComment[];
}

export type GithubAvailability =
  | { installed: false; authenticated: false; installMethod: 'homebrew' | 'manual' }
  | { installed: true; authenticated: boolean; installMethod: null };

type GithubSetupFailureReason =
  | 'busy'
  | 'installer_missing'
  | 'install_failed'
  | 'verification_failed'
  | 'browser_failed'
  | 'auth_failed'
  | 'timeout'
  | 'cancelled'
  | 'not_desktop';

export type GithubSetupResult =
  | { ok: true }
  | { ok: false; reason: GithubSetupFailureReason; message: string };

export interface CreatePrOptions {
  title: string;
  body?: string;
  base?: string;
  draft?: boolean;
  head?: string;
}

export interface CreatePrResult {
  ok: boolean;
  reason?: string;
  message?: string;
  url?: string | null;
  number?: number | null;
  pr?: PullRequest | null;
}

export interface PostCommentResult {
  ok: boolean;
  reason?: string;
  message?: string;
  url?: string | null;
}
