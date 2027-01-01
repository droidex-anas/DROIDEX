import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import {
  HEX_HASH,
  RunError,
  SAFE_BRANCH_REF,
  assertHash,
  execGit,
  filterExistingCommits,
  isNoSpaceError,
  noSpaceError,
} from './git.js';

export interface ProjectSnapshot {
  projectId: string;
  repoRoot: string;
  commit: string;
  offer: string[];
  skippedEnv: boolean;
  originUrl?: string;
  upstreamRef?: string;
}

export type BundleResult =
  | { needed: false; commit: string; bytes: 0 }
  | { needed: true; commit: string; filePath: string; bytes: number; cleanup(): Promise<void> };

const SCP_ORIGIN = /^([a-zA-Z0-9._-]+)@([a-zA-Z0-9.-]+):([^?\s#]+)$/;
const SNAPSHOT_ID = {
  GIT_AUTHOR_NAME: 'DROIDEX',
  GIT_AUTHOR_EMAIL: 'run@localhost',
  GIT_COMMITTER_NAME: 'DROIDEX',
  GIT_COMMITTER_EMAIL: 'run@localhost',
};
const SHALLOW_MSG =
  'This project is a shallow Git clone, so its missing history cannot be sent. Run "git fetch --unshallow" in this project and try again.';

/** Remove any credentials embedded in a remote URL before sharing it with another PC. */
export function sanitizeOriginUrl(rawUrl: string): string | undefined {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('-')) return undefined;
  const scp = SCP_ORIGIN.exec(trimmed);
  if (scp)
    return scp[2].startsWith('-') || scp[3].startsWith('-')
      ? undefined
      : `${scp[1]}@${scp[2]}:${scp[3]}`;
  try {
    const u = new URL(trimmed);
    if (!['https:', 'http:', 'ssh:', 'git:', 'file:'].includes(u.protocol)) return undefined;
    u.password = '';
    u.search = '';
    u.hash = '';
    u.username = u.protocol === 'ssh:' && u.username === 'git' ? 'git' : '';
    return u.toString();
  } catch {
    return undefined;
  }
}

const isEnvName = (p: string) =>
  basename(p).toLowerCase() === '.env' || basename(p).toLowerCase().startsWith('.env.');
const gitOpt = (cwd: string, args: readonly string[]) =>
  execGit(cwd, args).then(
    (s) => s.trim(),
    () => '',
  );

async function commitTree(
  repoRoot: string,
  tree: string,
  parents: string[],
  ref: string,
): Promise<string> {
  const date = `${(await gitOpt(repoRoot, ['show', '-s', '--format=%ct', ref])) || '0'} +0000`;
  const args = ['commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-m', 'DROIDEX run'];
  const sha = (
    await execGit(repoRoot, args, {
      env: { ...SNAPSHOT_ID, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    })
  ).trim();
  return assertHash(sha, 'snapshot commit');
}

/**
 * Snapshot everything Git does not ignore into one temporary commit without
 * touching the user's index, branch, working files, or refs. Untracked .env*
 * files are never included.
 */
export async function createSnapshot(folder: string): Promise<ProjectSnapshot> {
  const repoRoot = await execGit(folder, ['rev-parse', '--show-toplevel']).then(
    (s) => s.trim(),
    (err: unknown) => {
      if (isNoSpaceError(err)) throw noSpaceError();
      throw new RunError(
        'NOT_GIT_REPO',
        'This folder is not a Git project. Initialize a Git repository and make a commit first.',
      );
    },
  );
  const head = await execGit(repoRoot, ['rev-parse', '--verify', 'HEAD^{commit}']).then(
    (s) => s.trim(),
    (err: unknown) => {
      if (isNoSpaceError(err)) throw noSpaceError();
      throw new RunError(
        'NO_COMMIT',
        'This Git project has no commits yet. Make a first commit, then try again.',
      );
    },
  );

  const [roots, rawOrigin, upstreamRaw] = await Promise.all([
    execGit(repoRoot, ['rev-list', '--max-parents=0', 'HEAD']).then((s) => s.trim()),
    gitOpt(repoRoot, ['config', '--get', 'remote.origin.url']),
    gitOpt(repoRoot, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']),
  ]);
  const projectId = assertHash(roots.split('\n').at(-1) ?? '', 'project id');
  const originUrl = rawOrigin ? sanitizeOriginUrl(rawOrigin) : undefined;
  const candidate =
    originUrl && upstreamRaw.startsWith('origin/') ? `refs/heads/${upstreamRaw.slice(7)}` : '';
  const upstreamRef =
    SAFE_BRANCH_REF.test(candidate) && !candidate.includes('..') ? candidate : undefined;

  const tempDir = await mkdtemp(join(tmpdir(), 'droidex-snap-'));
  try {
    const env = { GIT_INDEX_FILE: join(tempDir, 'index') };
    await execGit(repoRoot, ['read-tree', 'HEAD'], { env });
    await execGit(repoRoot, ['add', '-u'], { env });

    const others = (
      await execGit(repoRoot, ['ls-files', '--others', '--exclude-standard', '-z'], { env })
    )
      .split('\0')
      .filter(Boolean);
    const untracked = others.filter((p) => !isEnvName(p));
    let skippedEnv = untracked.length < others.length;
    if (!skippedEnv && existsSync(join(repoRoot, '.env'))) {
      skippedEnv = !(await gitOpt(repoRoot, ['ls-files', '--error-unmatch', '--', '.env']));
    }
    if (untracked.length > 0) {
      await execGit(repoRoot, ['add', '--pathspec-from-file=-', '--pathspec-file-nul'], {
        env,
        input: Buffer.from(`${untracked.join('\0')}\0`, 'utf8'),
      });
    }

    const [tree, headTree, recent, upstreamTip, originHead] = await Promise.all([
      execGit(repoRoot, ['write-tree'], { env }).then((s) => s.trim()),
      execGit(repoRoot, ['rev-parse', 'HEAD^{tree}']).then((s) => s.trim()),
      gitOpt(repoRoot, ['rev-list', '--max-count=256', 'HEAD']),
      gitOpt(repoRoot, ['rev-parse', '--verify', '@{upstream}^{commit}']),
      gitOpt(repoRoot, ['rev-parse', '--verify', 'refs/remotes/origin/HEAD^{commit}']),
    ]);
    const commit = tree === headTree ? head : await commitTree(repoRoot, tree, [head], 'HEAD');
    const offer = [
      ...new Set(
        [commit, upstreamTip, originHead, ...recent.split('\n')].filter((id) => HEX_HASH.test(id)),
      ),
    ];
    return { projectId, repoRoot, commit, offer, skippedEnv, originUrl, upstreamRef };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function chainCommit(
  repoRoot: string,
  base: string,
  lastRun: string | undefined,
  known: string[],
): Promise<string> {
  if (!lastRun || !known.includes(lastRun) || lastRun === base) return base;
  const [tree, parent] = await Promise.all([
    execGit(repoRoot, ['rev-parse', `${base}^{tree}`]).then((s) => s.trim()),
    gitOpt(repoRoot, ['rev-parse', '--verify', `${base}^`]),
  ]);
  return commitTree(
    repoRoot,
    tree,
    parent && parent !== lastRun ? [parent, lastRun] : [lastRun],
    base,
  );
}

/**
 * Write only the commits missing from `have` to a Git bundle file.
 * Uses a temporary bare repo with alternates so no user ref is ever modified.
 */
export async function createBundle(options: {
  repoRoot: string;
  commit: string;
  have: readonly string[];
  lastRun?: string;
}): Promise<BundleResult> {
  const base = assertHash(options.commit, 'snapshot commit');
  const known = await filterExistingCommits(
    options.repoRoot,
    options.lastRun ? [...options.have, options.lastRun] : options.have,
  );
  const notArgs = known.length > 0 ? ['--not', ...known] : [];
  if (
    Number((await execGit(options.repoRoot, ['rev-list', '--count', base, ...notArgs])).trim()) ===
    0
  ) {
    return { needed: false, commit: base, bytes: 0 };
  }

  // Chain onto the copy's previous snapshot so unchanged unsaved files stay excluded.
  const commit = await chainCommit(options.repoRoot, base, options.lastRun, known);
  const [shallowRel, objectsRel] = await Promise.all([
    execGit(options.repoRoot, ['rev-parse', '--git-path', 'shallow']).then((s) => s.trim()),
    execGit(options.repoRoot, ['rev-parse', '--git-path', 'objects']).then((s) => s.trim()),
  ]);
  const shallowPath = resolve(options.repoRoot, shallowRel);
  const isShallow = existsSync(shallowPath);
  if (isShallow && known.length === 0) throw new RunError('SHALLOW_REPO', SHALLOW_MSG);

  const tempBare = await mkdtemp(join(tmpdir(), 'droidex-bare-'));
  const bundleDir = await mkdtemp(join(tmpdir(), 'droidex-bundle-'));
  const bundlePath = join(bundleDir, 'snapshot.bundle');
  try {
    await execGit(tempBare, ['init', '--bare', '-q']);
    await writeFile(
      join(tempBare, 'objects', 'info', 'alternates'),
      `${resolve(options.repoRoot, objectsRel)}\n`,
    );
    if (isShallow) await copyFile(shallowPath, join(tempBare, 'shallow'));
    await execGit(tempBare, ['update-ref', 'refs/droidex/run', commit]);
    await execGit(tempBare, ['bundle', 'create', bundlePath, 'refs/droidex/run', ...notArgs]);
    const { size } = await stat(bundlePath);
    return {
      needed: true,
      commit,
      filePath: bundlePath,
      bytes: size,
      cleanup: () => rm(bundleDir, { recursive: true, force: true }).catch(() => undefined),
    };
  } catch (err) {
    await rm(bundleDir, { recursive: true, force: true }).catch(() => undefined);
    if (isNoSpaceError(err)) throw noSpaceError();
    if (isShallow) throw new RunError('SHALLOW_REPO', SHALLOW_MSG);
    throw err;
  } finally {
    await rm(tempBare, { recursive: true, force: true }).catch(() => undefined);
  }
}
