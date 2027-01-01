import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { repositoryRoot, resolveCommit, worktreeHome } from '../gitWorktrees.js';
import { RUN_REF, RunError, execGit } from './git.js';
import { PRIVATE_KEY, hasPrivateName, holdsPrivateKey, isJson, nameFiles } from './privateFiles.js';

export interface ProjectSnapshot {
  /** The same for all worktrees of a project. */
  projectId: string;
  repoRoot: string;
  /** All files as one Git tree. */
  tree: string;
  /** Names the private files that stay on this PC. Never sent. */
  notSent?: string;
  /** How many those are, since the names are cut short. */
  notSentCount: number;
}

export type BundleResult =
  | { needed: false; commit: string; bytes: 0 }
  | { needed: true; commit: string; filePath: string; bytes: number; cleanup(): Promise<void> };

/** Always the same, so the same files give the same commit, which is not sent again. */
const SNAPSHOT_ID = {
  GIT_AUTHOR_NAME: 'DROIDEX',
  GIT_AUTHOR_EMAIL: 'run@localhost',
  GIT_COMMITTER_NAME: 'DROIDEX',
  GIT_COMMITTER_EMAIL: 'run@localhost',
  GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
  GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
};
const nulList = (items: readonly string[]) => Buffer.from(`${items.join('\0')}\0`, 'utf8');
const fromNulList = (raw: string) => raw.split('\0').filter(Boolean);

/**
 * Puts HEAD's version of every private file back into the temp index, and removes those
 * HEAD doesn't have. A deletion holds nothing private, so it goes along like any other.
 */
async function resetPrivateToHead(repoRoot: string, env: Record<string, string>) {
  const diff = ['diff-index', '--cached', '-z'];
  const raw = (await execGit(repoRoot, [...diff, 'HEAD'], { env })).split('\0');
  const changed: { oldMode: string; oldHash: string; path: string }[] = [];
  for (let i = 0; i + 1 < raw.length; i += 2) {
    const [oldMode, newMode, oldHash] = raw[i].slice(1).split(' ');
    if (newMode !== '000000') changed.push({ oldMode, oldHash, path: raw[i + 1] });
  }
  // Read as UTF-8, a name with invalid bytes (Linux allows them) can't be handed back to Git.
  const unreadable = changed.find(
    ({ path }) => path.includes('\uFFFD') && (hasPrivateName(path) || isJson(path)),
  );
  if (unreadable) {
    throw new RunError(
      `"${nameFiles([unreadable]) ?? ''}" may be private and has a name that can't be read. Rename it and try again.`,
    );
  }
  const json = changed.map(({ path }) => path).filter(isJson);
  const withKey = new Set<string>();
  if (json.length > 0) {
    // Against an empty tree, every line counts as new. As text, so .gitattributes hides no file.
    const empty = await execGit(repoRoot, ['hash-object', '-t', 'tree', '--stdin'], { input: '' });
    const search = ['--text', '--no-textconv', '--name-only', `-G${PRIVATE_KEY}`, empty.trim()];
    // In parts, since Windows takes no more than 32,767 characters on one command line.
    for (let i = 0; i < json.length; i += 100) {
      const part = json.slice(i, i + 100);
      const found = await execGit(repoRoot, [...diff, ...search, '--', ...part], { env });
      for (const path of fromNulList(found)) withKey.add(path);
    }
  }
  const reset = changed.filter(({ path }) => hasPrivateName(path) || withKey.has(path));
  if (reset.length > 0) {
    await execGit(repoRoot, ['update-index', '-z', '--index-info'], {
      env,
      input: nulList(reset.map((e) => `${e.oldMode} ${e.oldHash}\t${e.path}`)),
    });
  }
  return reset.map(({ oldMode, path }) =>
    oldMode === '000000' ? { path } : { path, note: 'committed version sent' },
  );
}

/** Submodules and Git LFS files would be missing in the copy. */
async function assertAllSent(repoRoot: string, env: Record<string, string>): Promise<void> {
  const [entries, paths] = await Promise.all([
    execGit(repoRoot, ['ls-files', '--stage', '-z'], { env }),
    execGit(repoRoot, ['ls-files', '-z'], { env }),
  ]);
  if (fromNulList(entries).some((entry) => entry.startsWith('160000 '))) {
    throw new RunError('Git submodules are not supported for remote runs yet.');
  }
  const attrs = await execGit(repoRoot, ['check-attr', '--cached', '-z', '--stdin', 'filter'], {
    env,
    input: paths,
  });
  // Each file gives its path, "filter" and the value.
  if (attrs.split('\0').some((value, i) => i % 3 === 2 && value === 'lfs')) {
    throw new RunError('Git LFS files are not supported for remote runs yet.');
  }
}

/**
 * Snapshot everything Git does not ignore into one Git tree without
 * touching the user's index, branch, working files, or refs. A private file goes
 * along only as it was last committed.
 */
export async function createSnapshot(folder: string): Promise<ProjectSnapshot> {
  const repoRoot = await repositoryRoot(folder);
  if (!repoRoot) {
    throw new RunError(
      'This folder is not a Git project. Initialize a Git repository and make a commit first.',
    );
  }
  if (!(await resolveCommit(repoRoot))) {
    throw new RunError('This Git project has no commits yet. Make a first commit, then try again.');
  }

  const [roots, home, indexRel] = await Promise.all([
    execGit(repoRoot, ['rev-list', '--max-parents=0', 'HEAD']),
    worktreeHome(repoRoot),
    execGit(repoRoot, ['rev-parse', '--git-path', 'index']),
  ]);
  // With its folder, since two projects that began as one share their first commit.
  const root = roots.trim().split('\n').at(-1) ?? '';
  const projectId = createHash('sha256').update(`${root} ${home}`).digest('hex');

  const tempDir = await mkdtemp(join(tmpdir(), 'droidex-snap-'));
  try {
    const tempIndex = join(tempDir, 'index');
    const env = { GIT_INDEX_FILE: tempIndex };
    const userIndex = resolve(repoRoot, indexRel.trim());
    const { mtimeMs } = await stat(userIndex);
    await copyFile(userIndex, tempIndex);
    // In whole seconds, so the copy is never newer than the real index (racy-git).
    const seconds = Math.floor(mtimeMs / 1000);
    await utimes(tempIndex, seconds, seconds);
    await execGit(repoRoot, ['add', '-u'], { env });

    const listOthers = ['ls-files', '--others', '--exclude-standard', '-z'];
    const [others, ignored] = await Promise.all([
      execGit(repoRoot, listOthers, { env }).then(fromNulList),
      execGit(repoRoot, [...listOthers, '--ignored', '--directory'], { env }).then(fromNulList),
    ]);
    const isPrivate = async (path: string, maxBytes?: number) =>
      hasPrivateName(path) ||
      (isJson(path) && (await holdsPrivateKey(join(repoRoot, path), maxBytes)));
    const kept: { path: string; note?: string }[] = [];
    const untracked: string[] = [];
    for (const path of others) {
      if (await isPrivate(path)) kept.push({ path });
      else if (!path.endsWith('/')) untracked.push(path);
    }
    // These are never sent, only named, so a large one isn't read to its end.
    for (const path of ignored) if (await isPrivate(path, 1024 * 1024)) kept.push({ path });
    kept.push(...(await resetPrivateToHead(repoRoot, env)));
    if (untracked.length > 0) {
      await execGit(
        repoRoot,
        ['add', '--sparse', '--pathspec-from-file=-', '--pathspec-file-nul'],
        { env, input: nulList(untracked) },
      );
    }

    await assertAllSent(repoRoot, env);
    const tree = (await execGit(repoRoot, ['write-tree'], { env })).trim();
    return { projectId, repoRoot, tree, notSent: nameFiles(kept), notSentCount: kept.length };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Writes the files to a Git bundle as one commit, without the project's history and
 * without those the last run there already brought.
 * Uses a temporary bare repo with alternates so no user ref is ever modified.
 */
export async function createBundle({
  repoRoot,
  tree,
  lastRun,
}: {
  repoRoot: string;
  tree: string;
  lastRun?: string;
}): Promise<BundleResult> {
  const [commit, objects] = await Promise.all([
    execGit(repoRoot, ['commit-tree', tree, '-m', 'DROIDEX run'], { env: SNAPSHOT_ID }),
    execGit(repoRoot, ['rev-parse', '--git-path', 'objects']),
  ]).then((answers) => answers.map((answer) => answer.trim()));
  if (commit === lastRun) return { needed: false, commit, bytes: 0 };

  // Git may have deleted the last run's files here since. Then all files go again.
  const isKnown =
    lastRun &&
    (await execGit(repoRoot, ['cat-file', '-e', `${lastRun}^{tree}`]).then(
      () => true,
      () => false,
    ));
  const known = isKnown ? [`^${lastRun}^{tree}`] : [];
  const tempDir = await mkdtemp(join(tmpdir(), 'droidex-bundle-'));
  const bare = join(tempDir, 'bare');
  const filePath = join(tempDir, 'snapshot.bundle');
  const cleanup = () => rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  try {
    await execGit(tempDir, ['init', '--bare', '-q', bare]);
    await writeFile(join(bare, 'objects', 'info', 'alternates'), `${resolve(repoRoot, objects)}\n`);
    await execGit(bare, ['update-ref', RUN_REF, commit]);
    await execGit(bare, ['bundle', 'create', filePath, RUN_REF, ...known]);
    const { size } = await stat(filePath);
    return { needed: true, commit, filePath, bytes: size, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
