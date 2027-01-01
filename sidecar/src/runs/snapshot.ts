import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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
import { PRIVATE_KEY, hasPrivateName, holdsPrivateKey, isJson, nameFiles } from './privateFiles.js';

export interface ProjectSnapshot {
  projectId: string;
  repoRoot: string;
  commit: string;
  offer: string[];
  /** Names the private files that stay on this PC. Never sent. */
  notSent?: string;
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

const gitOpt = (cwd: string, args: readonly string[]) =>
  execGit(cwd, args).then(
    (s) => s.trim(),
    () => '',
  );
const nulList = (items: readonly string[]) => Buffer.from(`${items.join('\0')}\0`, 'utf8');
const fromNulList = (raw: string) => raw.split('\0').filter(Boolean);

function parseTreeEntries(raw: string): { mode: string; oid: string; path: string }[] {
  return fromNulList(raw).flatMap((entry) => {
    const tab = entry.indexOf('\t');
    if (tab === -1) return [];
    const [mode, , oid] = entry.slice(0, tab).split(' ');
    return mode && oid ? [{ mode, oid, path: entry.slice(tab + 1) }] : [];
  });
}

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
      'GIT_FAILED',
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
 * touching the user's index, branch, working files, or refs. A private file goes
 * along only as it was last committed.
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
    if (existsSync(userIndex)) {
      const idxStat = await stat(userIndex, { bigint: true });
      await copyFile(userIndex, tempIndex);
      // Floor to whole seconds so the copy is never newer than the real index (racy-git).
      await utimes(
        tempIndex,
        Number(idxStat.atimeNs / 1_000_000_000n),
        Number(idxStat.mtimeNs / 1_000_000_000n),
      );
    } else {
      await execGit(repoRoot, ['read-tree', 'HEAD'], { env });
    }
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
    const notSent = nameFiles(kept);
    return { projectId, repoRoot, commit, offer, notSent, originUrl, upstreamRef };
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
