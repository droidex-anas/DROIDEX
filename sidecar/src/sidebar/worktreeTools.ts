import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { WorktreeCleanupResult } from '@droidex/protocol';
import { z } from 'zod';
import { finishedWorktree, worktrees } from '../../../electron/gitWorktrees.cjs';
import { canonicalPath, pathWithin } from '../filesystemPaths.js';
import { sessionTool } from '../mcpToolUtils.js';

export interface WorktreeHost {
  /** The real paths where a Project's chats and Bot's own agents work. */
  managedFolders(): string[];
  /** The app's guarded removal: it checks again, and moves the worktree's chats to the main checkout. */
  remove(main: string, worktree: string): Promise<WorktreeCleanupResult>;
}

type Worktree = Awaited<ReturnType<typeof worktrees>>[number];

/** Every check runs Git several times, and a repository can hold dozens of worktrees. */
const CHECKS_AT_ONCE = 6;
const MANAGED = 'A Project or one of your agents works in it.';

const listInput = z.object({
  folder: z
    .string()
    .min(1)
    .max(4_000)
    .describe('A folder in the repository, such as one of the workspaceFolders of session_list.'),
});

const removeInput = z.object({
  folder: z.string().min(1).max(4_000).describe('The folder given to worktree_list.'),
  path: z.string().min(1).max(4_000).describe('The path worktree_list gave.'),
});

/** Bot's alone: the user's Git worktrees, to clean up when they ask. */
export function worktreeTools(host: WorktreeHost) {
  return [
    sessionTool(
      'worktree_list',
      "List a repository's Git worktrees, whether each one's commits are in the main branch, and why one cannot be removed.",
      listInput,
      async ({ folder }) => {
        const [main, ...linked] = await repositoryWorktrees(folder);
        const managed = host.managedFolders();
        const rows: object[] = [];
        for (let next = 0; next < linked.length; next += CHECKS_AT_ONCE)
          rows.push(
            ...(await Promise.all(
              linked
                .slice(next, next + CHECKS_AT_ONCE)
                .map((worktree) => describe(worktree, managed)),
            )),
          );
        return { ok: true, main: main.path, worktrees: rows };
      },
    ),
    sessionTool(
      'worktree_remove',
      'Remove a worktree the user wants gone. Its branch stays, and its chats move to the main checkout. One in use, or with work Git does not keep, is left alone.',
      removeInput,
      async ({ folder, path }) => {
        const [main, ...linked] = await repositoryWorktrees(folder);
        const target = linked.find((worktree) => worktree.path === path);
        if (!target) throw new Error('No worktree of this repository has that path.');
        if (isManaged(path, host.managedFolders())) throw new Error(MANAGED);
        if (!existsSync(join(main.path, '.git')))
          throw new Error('This repository has no main checkout for its chats to move to.');
        const { status } = await host.remove(main.path, path);
        if (status === 'removed') return { ok: true, removed: path, branch: target.branch };
        if (status === 'removedWithoutReanchor')
          return { ok: true, removed: path, note: 'Its chats move once DROIDEX starts again.' };
        if (status === 'failed')
          throw new Error(
            `Git could not finish removing it, so part of ${path} may be gone. Look at what is left and tell the user.`,
          );
        throw new Error(
          'It was left alone: something is using it, or it holds work Git does not keep. worktree_list tells which work.',
        );
      },
    ),
  ];
}

async function repositoryWorktrees(folder: string): Promise<Worktree[]> {
  const found = await worktrees(folder, { live: true });
  if (found.length === 0) throw new Error(`${folder} is not in a Git repository.`);
  return found;
}

function isManaged(path: string, managed: readonly string[]): boolean {
  const root = canonicalPath(path);
  return managed.some((folder) => pathWithin(root, folder));
}

async function describe(worktree: Worktree, managed: readonly string[]) {
  const { merged, keep } = await finishedWorktree(worktree);
  const reason = isManaged(worktree.path, managed) ? MANAGED : keep;
  return {
    path: worktree.path,
    ...(worktree.branch ? { branch: worktree.branch } : { commit: worktree.head }),
    merged,
    ...(reason ? { cannotRemove: reason } : {}),
  };
}
