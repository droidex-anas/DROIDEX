import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  appendFile,
  lstat,
  mkdir,
  readFile,
  realpath,
  rmdir,
  stat,
  unlink,
} from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

import { childEnv } from './childEnv.js';
import { canonicalPath, pathWithin } from './filesystemPaths.js';
import { isPathInside } from './usage/isPathInside.js';

/* The git plumbing DROIDEX uses whenever it runs work in its own worktree:
   automation runs and project threads. Both keep the same shape,
   `<repo>/.worktrees/<name>/<repo>`, so a person can tell at a glance which
   checkouts the app made, and both refuse a path that leaves the repository
   through a symlink. */

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 30_000;
const MAX_BUFFER = 4 * 1024 * 1024;

export async function git(cwd: string, args: string[], timeout = GIT_TIMEOUT_MS): Promise<string> {
  const result = await execFileAsync('git', ['-C', cwd, ...args], {
    timeout,
    maxBuffer: MAX_BUFFER,
    windowsHide: true,
    // Git runs the user's hooks and aliases, so it starts from their environment.
    env: childEnv(),
  });
  return result.stdout.trim();
}

export async function requireDirectory(path: string, message: string): Promise<void> {
  try {
    if ((await stat(path)).isDirectory()) return;
  } catch {
    // The clear error below is shared by missing files and non-directories.
  }
  throw new Error(message);
}

export async function repositoryRoot(cwd: string): Promise<string> {
  return await git(cwd, ['rev-parse', '--show-toplevel']).catch(() => '');
}

/** The commit a new worktree starts from: an explicit base, else the checkout's HEAD. */
export async function resolveCommit(root: string, base?: string): Promise<string> {
  const revision = base?.trim() ? `${base.trim()}^{commit}` : 'HEAD^{commit}';
  return await git(root, ['rev-parse', '--verify', revision]).catch(() => '');
}

/**
 * The checkout that holds the worktrees DROIDEX makes: the repository's main one,
 * so none sits inside another worktree and goes when that one is removed.
 */
export async function worktreeHome(root: string): Promise<string> {
  const commonDir = resolve(root, await git(root, ['rev-parse', '--git-common-dir']));
  return basename(commonDir) === '.git' ? dirname(commonDir) : root;
}

function worktreePath(root: string, name: string): string {
  return join(root, '.worktrees', name, basename(root));
}

/** The worktree path for this name, numbered past any checkout already there. */
export function freeWorktreePath(root: string, name: string): string {
  let target = worktreePath(root, name);
  for (let suffix = 2; existsSync(target); suffix += 1) {
    target = worktreePath(root, `${name}-${String(suffix)}`);
  }
  return target;
}

export function sanitizeSegment(value: string): string {
  return value
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .replace(/-+/g, '-');
}

/**
 * Rejects a worktree path that leaves the repository through a symbolic link, so
 * a planted `.worktrees` link cannot redirect DROIDEX's writes elsewhere.
 */
export async function requireRealDirectoryPath(
  root: string,
  target: string,
  outsideMessage: string,
): Promise<void> {
  if (!isPathInside(root, target)) {
    throw new Error(outsideMessage);
  }
  const relativePath = relative(root, target);
  let current = root;
  for (const segment of relativePath.split(sep)) {
    current = join(current, segment);
    const entry = await lstat(current).catch(() => null);
    if (!entry) return;
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      throw new Error(
        `Could not create the worktree because ${current} is not a real directory. Remove or rename it and try again.`,
      );
    }
  }
}

export async function ensureWorktreeDirectoryIgnored(root: string): Promise<void> {
  try {
    const commonDir = resolve(root, await git(root, ['rev-parse', '--git-common-dir']));
    const excludePath = join(commonDir, 'info', 'exclude');
    let contents = '';
    try {
      contents = await readFile(excludePath, 'utf8');
    } catch {
      // The file is optional and can be created lazily.
    }
    if (/^\/?\.worktrees\/?$/m.test(contents)) return;
    await mkdir(dirname(excludePath), { recursive: true });
    const prefix = contents && !contents.endsWith('\n') ? '\n' : '';
    await appendFile(excludePath, `${prefix}/.worktrees/\n`, 'utf8');
  } catch {
    // Ignoring the folder is best effort; worktree creation remains authoritative.
  }
}

/** What keeps Git from running the repository's own hooks. */
export const HOOKS_OFF = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

/** Adds the worktree, on its own branch when one is named. */
export async function addWorktree(
  root: string,
  target: string,
  commit: string,
  branch?: string,
  config: readonly string[] = [],
): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const args = branch
    ? ['worktree', 'add', '-b', branch, target, commit]
    : ['worktree', 'add', '--detach', target, commit];
  await git(root, [...config, ...args], 90_000);
}

function parseWorktreePaths(output: string, separator: string): string[] {
  return output
    .split(separator)
    .filter((line) => line.startsWith('worktree '))
    .map((line) => line.slice('worktree '.length));
}

async function registeredWorktreePath(
  worktrees: readonly string[],
  target: string,
): Promise<string | null> {
  const targetPath = await realpath(target);
  for (const worktree of worktrees) {
    if ((await realpath(worktree).catch(() => '')) === targetPath) return worktree;
  }
  return null;
}

/** For a folder in one of a repository's worktrees, the same folder in its main checkout. */
export async function folderInMainCheckout(folder: string): Promise<string> {
  const root = await repositoryRoot(folder);
  if (!root) return folder;
  const main = await worktreeHome(root);
  if (main === root) return folder;
  // The folder's own .git file could name any repository, so that one has to know it.
  const listed = await git(main, ['worktree', 'list', '--porcelain', '-z']).catch(() => '');
  if (!(await registeredWorktreePath(parseWorktreePaths(listed, '\0'), root))) return folder;
  const same = join(main, relative(root, await realpath(folder)));
  // A link there leads to a folder that answers only for itself.
  return pathWithin(canonicalPath(main), canonicalPath(same)) ? same : folder;
}

/** True when the path is one DROIDEX made: `<repo>/.worktrees/<name>/<repo>`. */
async function isManagedWorktreePath(
  worktrees: readonly string[],
  target: string,
): Promise<boolean> {
  const targetPath = await realpath(target);
  for (const worktree of worktrees) {
    const ownerPath = await realpath(worktree).catch(() => '');
    if (!ownerPath || ownerPath === targetPath) continue;
    const parts = relative(ownerPath, targetPath).split(sep);
    if (
      parts.length === 3 &&
      parts[0] === '.worktrees' &&
      Boolean(parts[1]) &&
      parts[2] === basename(ownerPath)
    ) {
      return true;
    }
  }
  return false;
}

/** Removes a worktree DROIDEX made, keeping any that still holds work. */
export async function removeManagedWorktree(target: string): Promise<void> {
  // A symbolic link standing where a worktree was recorded resolves to whatever
  // it points at, and every check below runs on that instead. Drop the link and
  // stop: its destination belongs to someone else.
  const link = await lstat(target).catch(() => undefined);
  if (link?.isSymbolicLink()) {
    await unlink(target).catch(() => undefined);
    return;
  }
  let worktrees: string[];
  try {
    worktrees = parseWorktreePaths(
      await git(target, ['worktree', 'list', '--porcelain', '-z']),
      '\0',
    );
  } catch (error) {
    const failure = error as Error & { code?: number };
    if (failure.code !== 129) throw error;
    // Git < 2.36 lacks NUL-framed worktree listings; drop this fallback once DROIDEX requires Git 2.36+.
    worktrees = parseWorktreePaths(await git(target, ['worktree', 'list', '--porcelain']), '\n');
  }
  const main = worktrees[0];
  const canonicalTarget = await registeredWorktreePath(worktrees, target);
  if (!main || !canonicalTarget || !(await isManagedWorktreePath(worktrees, canonicalTarget))) {
    return;
  }
  if (await git(target, ['status', '--porcelain'])) return;
  await git(main, ['worktree', 'remove', canonicalTarget]);
  await git(main, ['worktree', 'prune']);
  await rmdir(dirname(canonicalTarget)).catch(() => undefined);
}
