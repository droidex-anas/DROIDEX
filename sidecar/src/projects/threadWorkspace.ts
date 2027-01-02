import { existsSync } from 'node:fs';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import {
  addWorktree,
  ensureWorktreeDirectoryIgnored,
  freeWorktreePath,
  git,
  HOOKS_OFF,
  removeManagedWorktree,
  repositoryRoot,
  requireDirectory,
  requireRealDirectoryPath,
  resolveCommit,
  sanitizeSegment,
  worktreeHome,
} from '../gitWorktrees.js';

/* A thread's own checkout: a worktree on its own branch, cut from a base the
   chat names or the checkout's HEAD. DROIDEX cuts one when another thread is
   already working in the checkout the new one would share, or when the chat
   asks for one, so neither thread ever sees the other's half-finished tree. */

interface ThreadWorkspaceRequest {
  /** The project's checkout, which the worktree is cut from. */
  cwd: string;
  title: string;
  /** Branch to create for the thread. Derived from the title when absent. */
  branch?: string;
  /** Commit-ish the branch starts at. The checkout's HEAD when absent. */
  base?: string;
  /** For one nobody watches being made. */
  withoutHooks?: true;
}

export interface ThreadWorkspace {
  cwd: string;
  branch: string;
  baseCommit: string;
}

const OUTSIDE_REPOSITORY = 'A thread worktree must stay inside the project repository.';

export interface ReservedThreadWorkspace extends ThreadWorkspace {
  root: string;
}

export function threadWorkspaceTarget(root: string, id: string, title: string, baseCommit: string) {
  return {
    root,
    cwd: join(root, '.worktrees', `bot-${id}`, basename(root)),
    // Pull requests show it. The id keeps it apart from another of the same title.
    branch: `${threadBranchName(title)}-${id.slice(0, 4)}`,
    baseCommit,
  };
}

/** Only a checkout registered to this repository on the reserved branch may be adopted. */
export async function hasThreadWorkspace(target: ReservedThreadWorkspace): Promise<boolean> {
  const { root, cwd, branch } = target;
  if ((await realpath(root)) !== root || (await repositoryRoot(root)) !== root)
    throw new Error('The reserved repository moved. Check the workspace before starting again.');
  await requireRealDirectoryPath(root, cwd, OUTSIDE_REPOSITORY);
  const entry = await lstat(cwd).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!entry) return false;
  const registered = await git(root, ['worktree', 'list', '--porcelain', '-z']);
  const branchRef = `refs/heads/${branch}`;
  if (
    !registered.split('\0\0').some((record) => {
      const [path, , ref, ...flags] = record.split('\0');
      return (
        path === `worktree ${cwd}` &&
        ref === `branch ${branchRef}` &&
        !flags.some((flag) => flag.startsWith('prunable') || flag.startsWith('locked'))
      );
    }) ||
    (await repositoryRoot(cwd)) !== cwd ||
    (await git(cwd, ['symbolic-ref', 'HEAD'])) !== branchRef ||
    (await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])) !==
      (await git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
  ) {
    throw new Error(
      `The reserved worktree is occupied, locked, or is no longer on ${branch}. Restore the exact checkout before retrying.`,
    );
  }
  return true;
}

export async function openThreadWorkspace(
  target: ReservedThreadWorkspace,
  requireCurrent: () => void,
) {
  if (await hasThreadWorkspace(target)) {
    requireCurrent();
    return;
  }
  const { root, cwd, branch, baseCommit } = target;
  requireCurrent();
  await ensureWorktreeDirectoryIgnored(root);
  await requireRealDirectoryPath(root, cwd, OUTSIDE_REPOSITORY);
  requireCurrent();
  const branchRef = `refs/heads/${branch}`;
  const existingCommit = await git(root, ['rev-parse', '--verify', '--quiet', branchRef]).catch(
    (error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 1) return '';
      throw error;
    },
  );
  requireCurrent();
  const args = [...HOOKS_OFF, 'worktree', 'add'];
  if (existingCommit) {
    const registered = await git(root, ['worktree', 'list', '--porcelain', '-z']);
    requireCurrent();
    const checkedOut = registered
      .split('\0\0')
      .some((record) => record.split('\0').includes(`branch ${branchRef}`));
    if (checkedOut) {
      throw new Error(
        `The reserved branch ${branch} is already checked out elsewhere. Restore the exact checkout before retrying.`,
      );
    }
    if (existingCommit !== baseCommit) {
      throw new Error(
        `The reserved branch ${branch} already exists at a different commit. Restore or remove it before retrying.`,
      );
    }
    // An interrupted `worktree add -b` removes the partial checkout but keeps the branch at baseCommit.
    args.push(cwd, branch);
  } else {
    // A reserved branch must be new. Git refuses collisions instead of renumbering it.
    args.push('-b', branch, cwd, baseCommit);
  }
  await mkdir(dirname(cwd), { recursive: true });
  requireCurrent();
  // Opening an unattended checkout must not run the repository's post-checkout hook.
  await git(root, args, 90_000);
  requireCurrent();
  if (!(await hasThreadWorkspace(target))) throw new Error('The reserved worktree disappeared.');
}

export async function createThreadWorkspace(
  request: ThreadWorkspaceRequest,
): Promise<ThreadWorkspace> {
  const selected = request.cwd.trim();
  if (!selected) throw new Error('A thread worktree needs the project to have a workspace folder.');
  await requireDirectory(selected, 'The project workspace folder no longer exists.');

  const root = await repositoryRoot(selected);
  if (!root) throw new Error('A thread worktree can only be created for a Git repository.');
  // A blank base names nothing, so it means HEAD, as no base does.
  const base = request.base?.trim() ?? '';
  const commit = await resolveCommit(root, base);
  if (!commit) {
    throw new Error(
      base
        ? `The base ${base} does not resolve to a commit in this repository.`
        : 'The project repository does not have a commit to branch from.',
    );
  }

  const branch = await freeBranch(root, threadBranchName(request.branch ?? request.title));
  const home = await worktreeHome(root);
  const workspace = {
    cwd: freeWorktreePath(home, branch.replaceAll('/', '-')),
    branch,
    baseCommit: commit,
  };
  await cutWorkspace(root, home, workspace, request.withoutHooks && HOOKS_OFF);
  return workspace;
}

async function cutWorkspace(
  root: string,
  home: string,
  workspace: ThreadWorkspace,
  config?: readonly string[],
): Promise<void> {
  const { cwd, branch, baseCommit } = workspace;
  await ensureWorktreeDirectoryIgnored(root);
  await requireRealDirectoryPath(home, cwd, OUTSIDE_REPOSITORY);
  try {
    await addWorktree(root, cwd, baseCommit, branch, config);
  } catch (error) {
    // A failed add can leave its new branch behind, and a failing hook its checkout too.
    await removeThreadWorkspace(root, workspace).catch(() => undefined);
    throw error;
  }
}

/**
 * A Project's own checkout: a worktree on `integration/<project>`, cut from the
 * chosen checkout's HEAD, where the lead runs and its workers' pull requests
 * merge. `folder` is the chosen folder inside it. Undefined when the folder is
 * not in a Git repository, or is not in the commit the branch starts from.
 */
export async function createIntegrationWorkspace(
  cwd: string,
  projectName: string,
): Promise<(ThreadWorkspace & { folder: string }) | undefined> {
  const root = await repositoryRoot(cwd);
  if (!root) return undefined;
  const commit = await resolveCommit(root);
  if (!commit) throw new Error('The repository does not have a commit to branch from yet.');
  // An ignored or never committed folder would not be in the new checkout.
  if (!(await git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD:./']).catch(() => '')))
    return undefined;
  const prefix = await git(cwd, ['rev-parse', '--show-prefix']);
  const branch = await freeBranch(root, `integration/${branchStem(projectName) || 'project'}`);
  const home = await worktreeHome(root);
  const workspace = {
    cwd: freeWorktreePath(home, branch.replaceAll('/', '-')),
    branch,
    baseCommit: commit,
  };
  await cutWorkspace(root, home, workspace);
  return { ...workspace, folder: resolve(workspace.cwd, prefix) };
}

/**
 * Brings a Project's checkout up to the work merged on origin, so the next worker
 * starts from it. Offline, or before the branch is first pushed, it stays as it is.
 */
export async function updateIntegrationCheckout(cwd: string, branch: string): Promise<void> {
  const merged = `refs/remotes/origin/${branch}`;
  try {
    await git(cwd, ['fetch', '--quiet', 'origin', `+refs/heads/${branch}:${merged}`]);
  } catch {
    return;
  }
  if ((await git(cwd, ['branch', '--show-current'])) === branch)
    await git(cwd, ['merge', '--ff-only', '--quiet', '--no-overwrite-ignore', merged]);
}

const CHANGE_COUNT_TIMEOUT_MS = 1_000;

/**
 * How many files a worker's checkout has changed since its worktree was
 * created: committed, uncommitted and untracked, ignored files left out.
 * Unknown when the checkout is gone or Git does not answer in time.
 */
export async function countChangedFiles(
  worktree: string,
  baseCommit: string,
): Promise<number | undefined> {
  // Pinned to the worktree's own repository, so a checkout that is gone never
  // counts the Project folder around it.
  const pinned = ['--no-optional-locks', '--git-dir=.git', '--work-tree=.'];
  const run = (args: string[]) => git(worktree, [...pinned, ...args], CHANGE_COUNT_TIMEOUT_MS);
  const paths = async (args: string[]) => (await run(args)).split(/\r?\n/).filter(Boolean);
  try {
    // A checkout that took in newer default-branch commits counts from where it
    // meets that branch, so the commits it took in are not its changes. Once
    // its own work is merged there too, that point is its tip and shows nothing.
    const [meets, onDefault, head] = await Promise.all([
      run(['merge-base', 'refs/remotes/origin/HEAD', 'HEAD']).catch(() => ''),
      run(['merge-base', '--is-ancestor', baseCommit, 'refs/remotes/origin/HEAD']).then(
        () => true,
        () => false,
      ),
      run(['rev-parse', 'HEAD']),
    ]);
    const since = meets && onDefault && meets !== head ? meets : baseCommit;
    const [tracked, untracked] = await Promise.all([
      paths(['diff', '--name-only', '--no-renames', since, '--']),
      paths(['ls-files', '--others', '--exclude-standard']),
    ]);
    // A file taken out of the index but left on disk is in both lists.
    return new Set([...tracked, ...untracked]).size;
  } catch {
    return undefined;
  }
}

/**
 * Takes back a worktree cut for a thread or Project that never started. A
 * worktree that holds changes is kept, and its branch with it.
 */
export async function removeThreadWorkspace(
  projectCwd: string,
  workspace: ThreadWorkspace,
): Promise<void> {
  if (existsSync(workspace.cwd)) await removeManagedWorktree(workspace.cwd);
  if (existsSync(workspace.cwd)) return;
  // Only while it still points at its first commit: a failed add can name a
  // branch someone else created meanwhile.
  await git(projectCwd, [
    'update-ref',
    '-d',
    `refs/heads/${workspace.branch}`,
    workspace.baseCommit,
  ]);
}

// Threads live under one prefix so a repository's branch list says which
// branches DROIDEX opened and which task each one carries.
function threadBranchName(value: string): string {
  // Sanitizing flattens a slash, so a chat asking for "thread/rename-api" must
  // not come back as thread/thread-rename-api.
  return `thread/${branchStem(value).replace(/^thread-[.-]*/, '') || 'work'}`;
}

/** A Git ref may not hold "..", nor end in "." or ".lock". */
function branchStem(value: string): string {
  return sanitizeSegment(value)
    .replace(/\.{2,}/g, '.')
    .slice(0, 48)
    .replace(/([.-]|\.lock)+$/, '');
}

async function freeBranch(root: string, name: string): Promise<string> {
  for (let suffix = 1; suffix < 50; suffix += 1) {
    const candidate = suffix === 1 ? name : `${name}-${String(suffix)}`;
    const taken = await git(root, [
      'for-each-ref',
      `refs/heads/${candidate}`,
      `refs/remotes/origin/${candidate}`,
    ]);
    if (!taken) return candidate;
  }
  throw new Error('Too many branches already use this name.');
}
