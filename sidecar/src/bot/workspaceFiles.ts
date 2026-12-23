import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { BotFileRow } from '@droidex/protocol';
import { resolveAndReadAllowedArtifactPath } from '../library/librarySourcePath.js';
import type { BotChildLaunch } from './botStore.js';
import { controlledGitEnv } from './checkoutGit.js';

// The files a child leaves where it works. They are listed inside a store
// commit, so everything here is synchronous, and only a reftable repository
// needs a Git process.

/** What HEAD holds in a reftable repository, whose real HEAD only Git can read. */
const REFTABLE_HEAD = 'ref: refs/heads/.invalid';

/**
 * Whether the child's worktree is still the one reserved for it: the granted
 * checkout has not moved, and the reserved path is the worktree Git registered
 * there on the reserved branch, which is how threadWorkspace.ts knows it too.
 * Whatever else now stands at that path was never granted. Outside Git the
 * granted folder is all there is to find.
 */
export function reservedWorktree({
  workspaceGrant,
  workspace,
}: Pick<BotChildLaunch, 'workspaceGrant' | 'workspace'>): BotFileRow['availability'] {
  const { root, cwd } = workspace;
  if (!existsSync(cwd)) return 'missing';
  try {
    const inPlace =
      realpathSync.native(workspaceGrant) === root && realpathSync.native(cwd) === cwd;
    const isReserved =
      !('branch' in workspace) || isRegisteredWorktree(root, cwd, workspace.branch);
    return inPlace && isReserved ? 'available' : 'revoked';
  } catch {
    return 'revoked';
  }
}

/** Git links a worktree both ways: its `.git` file names its entry in the repository, which names it back. */
function isRegisteredWorktree(root: string, cwd: string, branch: string): boolean {
  const entry = gitDirectory(cwd);
  const registered = resolve(entry, readFileSync(join(entry, 'gitdir'), 'utf8').trim());
  return (
    registered === join(cwd, '.git') &&
    dirname(entry) === join(commonDirectory(root), 'worktrees') &&
    checkedOutRef(entry) === `refs/heads/${branch}`
  );
}

/** The branch ref a worktree's entry has checked out. A detached or malformed HEAD names none, and throws. */
function checkedOutRef(entry: string): string {
  const head = readFileSync(join(entry, 'HEAD'), 'utf8').trim();
  if (!head.startsWith('ref: ')) throw new Error('HEAD names no branch.');
  if (head !== REFTABLE_HEAD) return head.slice('ref: '.length);
  return execFileSync('git', ['--git-dir', entry, 'symbolic-ref', '--quiet', 'HEAD'], {
    encoding: 'utf8',
    env: controlledGitEnv(),
    stdio: 'pipe',
    timeout: 5_000,
    windowsHide: true,
  }).trim();
}

function gitDirectory(checkout: string): string {
  const link = join(checkout, '.git');
  if (statSync(link).isDirectory()) return realpathSync.native(link);
  const target = readFileSync(link, 'utf8')
    .replace(/^gitdir: /, '')
    .trim();
  return realpathSync.native(resolve(checkout, target));
}

/** The repository all its worktrees share. The granted checkout may itself be a linked worktree. */
function commonDirectory(root: string): string {
  const directory = gitDirectory(root);
  const shared = join(directory, 'commondir');
  if (!existsSync(shared)) return directory;
  return realpathSync.native(resolve(directory, readFileSync(shared, 'utf8').trim()));
}

export interface WorkspaceFile {
  path: string;
  sha256: string;
}

/** Reads a file inside `cwd`, refusing any path or link that leads out of it. */
export function readWorkspaceFile(path: string, cwd: string): WorkspaceFile {
  const { sourcePath, bytes } = resolveAndReadAllowedArtifactPath(path, [cwd], true);
  if (!bytes) throw new Error('The workspace file could not be read.');
  return { path: sourcePath, sha256: createHash('sha256').update(bytes).digest('hex') };
}
