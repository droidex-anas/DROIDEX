import { existsSync, lstatSync } from 'node:fs';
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
const nulList = (items: readonly string[]) => Buffer.from(`${items.join('\0')}\0`, 'utf8');

function parseTreeEntries(raw: string): { mode: string; oid: string; path: string }[] {
  return raw
    .split('\0')
    .filter(Boolean)
    .flatMap((entry) => {
      const tab = entry.indexOf('\t');
      if (tab === -1) return [];
      const [mode, , oid] = entry.slice(0, tab).split(' ');
      return mode && oid ? [{ mode, oid, path: entry.slice(tab + 1) }] : [];
    });
}

/**
 * Force every .env / .env.* entry in the temp index to match HEAD exactly
 * (same mode and blob, or absent if HEAD has none). Returns true if the user's
 * version differed from HEAD and was left out.
 */
async function resetEnvToHead(repoRoot: string, env: Record<string, string>): Promise<boolean> {
  const [headRaw, indexRaw] = await Promise.all([
    execGit(repoRoot, ['ls-tree', '-r', '-z', 'HEAD']),
    execGit(repoRoot, ['ls-files', '-s', '-z'], { env }),
  ]);
  const headEnv = new Map(
    parseTreeEntries(headRaw)
      .filter((e) => isEnvName(e.path))
      .map((e) => [e.path, `${e.mode} ${e.oid}`]),
  );
  const indexEnv = new Map<string, string[]>();
  for (const entry of indexRaw.split('\0')) {
    const tab = entry.indexOf('\t');
    if (tab === -1) continue;
    const path = entry.slice(tab + 1);
    if (!isEnvName(path)) continue;
    const [mode, oid, stage] = entry.slice(0, tab).split(' ');
    const list = indexEnv.get(path) ?? [];
    list.push(`${mode} ${oid} ${stage}`);
    indexEnv.set(path, list);
  }

  const toRemove: string[] = [...indexEnv.keys()].filter((p) => !headEnv.has(p));
  const toRestore: [string, string][] = [];
  const unchanged: string[] = [];
  for (const [path, headSpec] of headEnv) {
    const entries = indexEnv.get(path);
    if (entries?.length === 1 && entries[0] === `${headSpec} 0`) {
      unchanged.push(path);
    } else {
      if (entries) toRemove.push(path);
      toRestore.push([path, headSpec]);
    }
  }
  if (toRemove.length > 0) {
    await execGit(repoRoot, ['update-index', '--force-remove', '-z', '--stdin'], {
      env,
      input: nulList(toRemove),
    });
  }
  if (toRestore.length > 0) {
    await execGit(repoRoot, ['update-index', '-z', '--index-info'], {
      env,
      input: Buffer.from(toRestore.map(([p, spec]) => `${spec}\t${p}\0`).join(''), 'utf8'),
    });
  }
  if (toRemove.length > 0 || toRestore.length > 0) return true;
  if (unchanged.length === 0) return false;

  // Clear skip-worktree and assume-unchanged separately: update-index takes one mode per call.
  const input = nulList(unchanged);
  await execGit(repoRoot, ['update-index', '--no-skip-worktree', '-z', '--stdin'], { env, input });
  await execGit(repoRoot, ['update-index', '--no-assume-unchanged', '-z', '--stdin'], {
    env,
    input,
  });
  const dirty = (
    await execGit(repoRoot, ['diff', '--name-only', '-z', '--', ...unchanged], { env })
  )
    .split('\0')
    .filter(Boolean);
  return dirty.some((p) => {
    try {
      lstatSync(join(repoRoot, p));
      return true;
    } catch {
      return false;
    }
  });
}

async function assertSupportedTree(
  repoRoot: string,
  tree: string,
  env: Record<string, string>,
): Promise<void> {
  const entries = parseTreeEntries(await execGit(repoRoot, ['ls-tree', '-r', '-z', tree]));
  if (entries.some((e) => e.mode === '160000')) {
    throw new RunError('GIT_FAILED', 'Git submodules are not supported for remote runs yet.');
  }
  if (entries.length === 0) return;
  const attrs = (
    await execGit(repoRoot, ['check-attr', '--cached', '-z', '--stdin', 'filter'], {
      env,
      input: nulList(entries.map((e) => e.path)),
    })
  ).split('\0');
  for (let i = 2; i < attrs.length; i += 3) {
    if (attrs[i] === 'lfs') {
      throw new RunError('GIT_FAILED', 'Git LFS files are not supported for remote runs yet.');
    }
  }
}

async function commitTree(
  repoRoot: string,
  tree: string,
  parents: string[],
  ref: string,
): Promise<string> {
  const rawDate = await gitOpt(repoRoot, [
    '-c',
    'log.showSignature=false',
    'show',
    '-s',
    '--format=%ct',
    ref,
  ]);
  const date = `${/^\d+$/.test(rawDate) ? rawDate : '0'} +0000`;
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
 * touching the user's index, branch, working files, or refs. Every .env / .env.*
 * path matches HEAD exactly (or is absent if HEAD has none).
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

  const [roots, rawOrigin, upstreamRaw, indexRel] = await Promise.all([
    execGit(repoRoot, ['rev-list', '--max-parents=0', 'HEAD']).then((s) => s.trim()),
    gitOpt(repoRoot, ['config', '--get', 'remote.origin.url']),
    gitOpt(repoRoot, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']),
    execGit(repoRoot, ['rev-parse', '--git-path', 'index']).then((s) => s.trim()),
  ]);
  const projectId = assertHash(roots.split('\n').at(-1) ?? '', 'project id');
  const originUrl = rawOrigin ? sanitizeOriginUrl(rawOrigin) : undefined;
  const candidate =
    originUrl && upstreamRaw.startsWith('origin/') ? `refs/heads/${upstreamRaw.slice(7)}` : '';
  const upstreamRef =
    SAFE_BRANCH_REF.test(candidate) && !candidate.includes('..') ? candidate : undefined;

  const tempDir = await mkdtemp(join(tmpdir(), 'droidex-snap-'));
  try {
    const tempIndex = join(tempDir, 'index');
    const env = { GIT_INDEX_FILE: tempIndex };
    const userIndex = resolve(repoRoot, indexRel);
    if (existsSync(userIndex)) await copyFile(userIndex, tempIndex);
    else await execGit(repoRoot, ['read-tree', 'HEAD'], { env });
    await execGit(repoRoot, ['add', '-u'], { env });

    const others = (
      await execGit(repoRoot, ['ls-files', '--others', '--exclude-standard', '-z'], { env })
    )
      .split('\0')
      .filter(Boolean);
    const untracked = others.filter((p) => !isEnvName(p));
    let skippedEnv = untracked.length < others.length;
    if (untracked.length > 0) {
      await execGit(repoRoot, ['add', '--pathspec-from-file=-', '--pathspec-file-nul'], {
        env,
        input: nulList(untracked),
      });
    }
    if (await resetEnvToHead(repoRoot, env)) skippedEnv = true;
    if (!skippedEnv) {
      const ignored = (
        await execGit(
          repoRoot,
          ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'],
          { env },
        )
      ).split('\0');
      skippedEnv = ignored.some((p) => Boolean(p) && !p.endsWith('/') && isEnvName(p));
    }

    const [tree, headTree, recent, upstreamTip, originHead] = await Promise.all([
      execGit(repoRoot, ['write-tree'], { env }).then((s) => s.trim()),
      execGit(repoRoot, ['rev-parse', 'HEAD^{tree}']).then((s) => s.trim()),
      gitOpt(repoRoot, ['rev-list', '--max-count=256', 'HEAD']),
      gitOpt(repoRoot, ['rev-parse', '--verify', '@{upstream}^{commit}']),
      gitOpt(repoRoot, ['rev-parse', '--verify', 'refs/remotes/origin/HEAD^{commit}']),
    ]);
    await assertSupportedTree(repoRoot, tree, env);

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
