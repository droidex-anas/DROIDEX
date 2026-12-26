export interface RepoStatus {
  repoRoot: string | null;
  branch: string | null;
  changed: number;
  staged: number;
  unstaged: number;
  untracked: number;
}
