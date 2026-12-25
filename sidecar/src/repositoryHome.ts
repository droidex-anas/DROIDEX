import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/* The checkout a folder belongs to, with every worktree resolved to the
   repository it was cut from, so work done from a worktree and from the main
   checkout shares one identity. Read from disk rather than asked of Git,
   because callers need it synchronously. */
export function repositoryHome(cwd: string): string {
  const start = resolve(cwd);
  for (let folder = start; ; folder = dirname(folder)) {
    const dotGit = join(folder, '.git');
    if (existsSync(dotGit)) {
      const checkout = realpathSync(folder);
      if (statSync(dotGit).isDirectory()) return checkout;
      // A worktree's .git is a file naming its place inside the repository's .git.
      const worktreeOf = /^gitdir: (.+)[\\/]\.git[\\/]worktrees[\\/]/.exec(
        readFileSync(dotGit, 'utf8'),
      );
      return worktreeOf ? resolve(checkout, worktreeOf[1]) : checkout;
    }
    if (dirname(folder) === folder) return start;
  }
}
