import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import { HEX_HASH, RunError, assertHash, execGit, isNoSpaceError, noSpaceError } from './git.js';

export interface ProjectSnapshot {
  projectId: string;
  repoRoot: string;
  commit: string;
  head: string;
  originUrl?: string;
  upstreamRef?: string;
}

export type BundleResult =
  | { needed: false; bytes: 0 }
  | {
      needed: true;
      filePath: string;
      bytes: number;
      openStream(): Readable;
      cleanup(): Promise<void>;
    };

export interface CreateBundleOptions {
  repoRoot: string;
  commit: string;
  have: readonly string[];
  outputPath?: string;
}

const SCP_ORIGIN = /^([a-zA-Z0-9._-]+)@([a-zA-Z0-9.-]+):([^?\s#]+)$/;
const SAFE_BRANCH_REF = /^refs\/heads\/[^\s~^:?*[\]\\]+$/;
const SNAPSHOT_IDENTITY = {
  GIT_AUTHOR_NAME: 'DROIDEX',
  GIT_AUTHOR_EMAIL: 'run@localhost',
  GIT_COMMITTER_NAME: 'DROIDEX',
  GIT_COMMITTER_EMAIL: 'run@localhost',
};

/** Remove any credentials embedded in a remote URL before sharing it with another PC. */
export function sanitizeOriginUrl(rawUrl: string): string | undefined {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith('-')) return undefined;

  const scp = SCP_ORIGIN.exec(trimmed);
  if (scp) {
    const [, user, host, path] = scp;
    if (host.startsWith('-') || path.startsWith('-')) return undefined;
    return `${user}@${host}:${path}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (!['https:', 'http:', 'ssh:', 'git:', 'file:'].includes(parsed.protocol)) {
    return undefined;
  }
  parsed.password = '';
  parsed.search = '';
  parsed.hash = '';
  if (parsed.protocol === 'ssh:') {
    if (parsed.username !== 'git') parsed.username = '';
  } else {
    parsed.username = '';
  }
  return parsed.toString();
}

function isUntrackedEnvFile(relativePath: string): boolean {
  const name = basename(relativePath).toLowerCase();
  return name === '.env' || name.startsWith('.env.');
}

async function resolveUpstreamRef(repoRoot: string): Promise<string | undefined> {
  const upstream = await execGit(repoRoot, [
    'rev-parse',
    '--abbrev-ref',
    '--symbolic-full-name',
    '@{upstream}',
  ])
    .then((out) => out.trim())
    .catch(() => '');
  if (!upstream.startsWith('origin/')) return undefined;
  const candidate = `refs/heads/${upstream.slice('origin/'.length)}`;
  if (!SAFE_BRANCH_REF.test(candidate) || candidate.includes('..')) return undefined;
  return candidate;
}

/**
 * Snapshot everything Git does not ignore into a single commit without touching
 * the user's index, branch, working files, or refs. Untracked .env and .env.*
 * files are always excluded even when not listed in .gitignore.
 */
export async function createSnapshot(folder: string): Promise<ProjectSnapshot> {
  const repoRoot = await execGit(folder, ['rev-parse', '--show-toplevel'])
    .then((out) => out.trim())
    .catch((err: unknown) => {
      if (isNoSpaceError(err)) throw noSpaceError();
      throw new RunError(
        'NOT_GIT_REPO',
        'This folder is not a Git project. Initialize a Git repository and make a commit first.',
      );
    });

  const head = await execGit(repoRoot, ['rev-parse', '--verify', 'HEAD^{commit}'])
    .then((out) => out.trim())
    .catch((err: unknown) => {
      if (isNoSpaceError(err)) throw noSpaceError();
      throw new RunError(
        'NO_COMMIT',
        'This Git project has no commits yet. Make a first commit, then try again.',
      );
    });

  const roots = (await execGit(repoRoot, ['rev-list', '--max-parents=0', 'HEAD'])).trim();
  const projectId = assertHash(roots.split('\n').at(-1) ?? '', 'project id');

  const rawOrigin = await execGit(repoRoot, ['config', '--get', 'remote.origin.url'])
    .then((out) => out.trim())
    .catch(() => '');
  const originUrl = rawOrigin ? sanitizeOriginUrl(rawOrigin) : undefined;
  const upstreamRef = originUrl ? await resolveUpstreamRef(repoRoot) : undefined;

  const tempDir = await mkdtemp(join(tmpdir(), 'droidex-snap-'));
  try {
    const indexEnv = { GIT_INDEX_FILE: join(tempDir, 'index') };
    await execGit(repoRoot, ['read-tree', 'HEAD'], { env: indexEnv });
    await execGit(repoRoot, ['add', '-u'], { env: indexEnv });

    const untrackedRaw = await execGit(
      repoRoot,
      ['ls-files', '--others', '--exclude-standard', '-z'],
      {
        env: indexEnv,
      },
    );
    const untracked = untrackedRaw
      .split('\0')
      .filter((entry) => entry.length > 0 && !isUntrackedEnvFile(entry));

    if (untracked.length > 0) {
      await execGit(repoRoot, ['add', '--pathspec-from-file=-', '--pathspec-file-nul'], {
        env: indexEnv,
        input: Buffer.from(`${untracked.join('\0')}\0`, 'utf8'),
      });
    }

    const tree = (await execGit(repoRoot, ['write-tree'], { env: indexEnv })).trim();
    const headTree = (await execGit(repoRoot, ['rev-parse', 'HEAD^{tree}'])).trim();
    if (tree === headTree) {
      return { projectId, repoRoot, commit: head, head, originUrl, upstreamRef };
    }

    const headTimestamp = (await execGit(repoRoot, ['show', '-s', '--format=%ct', 'HEAD'])).trim();
    const date = `${headTimestamp || '0'} +0000`;
    const commit = (
      await execGit(repoRoot, ['commit-tree', tree, '-p', head, '-m', 'DROIDEX run'], {
        env: { ...SNAPSHOT_IDENTITY, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      })
    ).trim();

    return {
      projectId,
      repoRoot,
      commit: assertHash(commit, 'snapshot commit'),
      head,
      originUrl,
      upstreamRef,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function filterKnownCommits(
  repoRoot: string,
  candidates: readonly string[],
): Promise<string[]> {
  const valid = [...new Set(candidates.filter((id) => HEX_HASH.test(id)))];
  if (valid.length === 0) return [];
  const raw = await execGit(repoRoot, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], {
    input: `${valid.join('\n')}\n`,
  });
  const known: string[] = [];
  for (const line of raw.split('\n')) {
    const [oid, kind] = line.trim().split(' ');
    if (kind === 'commit' && oid && HEX_HASH.test(oid)) known.push(oid);
  }
  return known;
}

/**
 * Create a Git bundle file containing only commits missing from `have`.
 * Uses a temporary bare repo with object alternates so no ref in the user's
 * repository is ever created or modified.
 */
export async function createBundle(options: CreateBundleOptions): Promise<BundleResult> {
  const commit = assertHash(options.commit, 'snapshot commit');
  const known = await filterKnownCommits(options.repoRoot, options.have);

  const countArgs =
    known.length > 0
      ? ['rev-list', '--count', commit, '--not', ...known]
      : ['rev-list', '--count', commit];
  const missingCount = Number((await execGit(options.repoRoot, countArgs)).trim());
  if (missingCount === 0) {
    return { needed: false, bytes: 0 };
  }

  const objectsRel = (
    await execGit(options.repoRoot, ['rev-parse', '--git-path', 'objects'])
  ).trim();
  const objectsDir = resolve(options.repoRoot, objectsRel);
  const tempBare = await mkdtemp(join(tmpdir(), 'droidex-bare-'));
  let ownedDir: string | undefined;
  const bundlePath =
    options.outputPath ??
    join((ownedDir = await mkdtemp(join(tmpdir(), 'droidex-bundle-'))), 'snapshot.bundle');

  try {
    await execGit(tempBare, ['init', '--bare', '-q']);
    await writeFile(join(tempBare, 'objects', 'info', 'alternates'), `${objectsDir}\n`, 'utf8');
    await execGit(tempBare, ['update-ref', 'refs/droidex/run', commit]);

    const bundleArgs =
      known.length > 0
        ? ['bundle', 'create', bundlePath, 'refs/droidex/run', '--not', ...known]
        : ['bundle', 'create', bundlePath, 'refs/droidex/run'];
    await execGit(tempBare, bundleArgs);

    const { size } = await stat(bundlePath);
    return {
      needed: true,
      filePath: bundlePath,
      bytes: size,
      openStream: () => createReadStream(bundlePath),
      cleanup: async () => {
        if (ownedDir) {
          await rm(ownedDir, { recursive: true, force: true }).catch(() => undefined);
        } else {
          await rm(bundlePath, { force: true }).catch(() => undefined);
        }
      },
    };
  } catch (err) {
    if (ownedDir) {
      await rm(ownedDir, { recursive: true, force: true }).catch(() => undefined);
    }
    if (isNoSpaceError(err)) throw noSpaceError();
    throw err;
  } finally {
    await rm(tempBare, { recursive: true, force: true }).catch(() => undefined);
  }
}
