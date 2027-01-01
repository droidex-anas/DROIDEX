import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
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
import { runCommand } from './runWorker.js';
import { sanitizeOriginUrl } from './snapshot.js';

export interface FetchProjectBaseResult {
  copyDir: string;
  have: string[];
  lastRun?: string;
  remoteWarning?: string;
}

export interface ApplyProjectSnapshotResult {
  copyDir: string;
  installed: { dir: string; durationMs: number }[];
  installErrors: { dir: string; error: string }[];
}

const LOCK_COMMANDS: Record<string, string> = {
  'package-lock.json': 'npm ci --no-audit --no-fund',
  'pnpm-lock.yaml': 'pnpm install --frozen-lockfile',
  'yarn.lock': 'yarn install --frozen-lockfile',
  'bun.lock': 'bun install --frozen-lockfile',
  'bun.lockb': 'bun install --frozen-lockfile',
};
const FETCH_TIMEOUT_MS = 15 * 60 * 1000;
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;

/** Lock every Git operation to this project copy so a damaged .git never reaches an outer repo. */
function copyGitEnv(copyDir: string, env?: Record<string, string>): Record<string, string> {
  return { ...env, GIT_DIR: join(copyDir, '.git'), GIT_WORK_TREE: copyDir };
}

function execCopyGit(
  copyDir: string,
  args: readonly string[],
  options: {
    env?: Record<string, string>;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<string> {
  return execGit(copyDir, args, { ...options, env: copyGitEnv(copyDir, options.env) });
}

async function ensureCopyRepo(copiesDir: string, projectId: string): Promise<string> {
  const copyDir = join(copiesDir, assertHash(projectId, 'project id'));
  await mkdir(copyDir, { recursive: true });
  try {
    await execCopyGit(copyDir, ['init', '-q']);
    await execCopyGit(copyDir, ['rev-list', '-1', '--all']);
    await execCopyGit(copyDir, ['ls-files', '--', '.droidex-check']);
  } catch (err) {
    if (isNoSpaceError(err)) throw err;
    // Keep ignored files like node_modules and any user .env; replace only the broken .git directory.
    await rm(join(copyDir, '.git'), { recursive: true, force: true });
    await execCopyGit(copyDir, ['init', '-q']);
  }
  return copyDir;
}

/** Only the folders made here: nothing a user put beside them or that a link leads to. */
export async function listProjectCopies(copiesDir: string): Promise<string[]> {
  const isFolder = await lstat(copiesDir).then(
    (found) => found.isDirectory(),
    () => false,
  );
  if (!isFolder) return [];
  const entries = await readdir(copiesDir, { withFileTypes: true });
  return entries
    .filter((found) => found.isDirectory() && HEX_HASH.test(found.name))
    .map(({ name }) => name);
}

async function fetchRemote(
  copyDir: string,
  originUrl?: string,
  upstreamRef?: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const safeUrl = originUrl ? sanitizeOriginUrl(originUrl) : undefined;
  if (!safeUrl) return undefined;
  try {
    const opts = { timeoutMs: FETCH_TIMEOUT_MS, signal };
    // As one pack, so a fetch that is ended midway leaves no half commit behind.
    const fetch = ['-c', 'fetch.unpackLimit=1', 'fetch', '-q', '--no-tags', '--', safeUrl];
    await execCopyGit(copyDir, [...fetch, '+HEAD:refs/droidex/origin/HEAD'], opts);
    if (upstreamRef && SAFE_BRANCH_REF.test(upstreamRef) && !upstreamRef.includes('..')) {
      await execCopyGit(
        copyDir,
        [...fetch, `+${upstreamRef}:refs/droidex/origin/upstream`],
        opts,
      ).catch(() => undefined);
    }
    return undefined;
  } catch (err) {
    if (signal?.aborted || isNoSpaceError(err)) throw err;
    return 'Could not reach GitHub from this PC. Sending the full project directly instead.';
  }
}

/**
 * Fetch what the Git remote already has into this PC's project copy, then
 * return which of the asking PC's offered commits this copy already holds.
 */
export async function fetchProjectBase(options: {
  copiesDir: string;
  projectId: string;
  originUrl?: string;
  upstreamRef?: string;
  offer?: readonly string[];
  signal?: AbortSignal;
}): Promise<FetchProjectBaseResult> {
  const copyDir = await ensureCopyRepo(options.copiesDir, options.projectId);
  const remoteWarning = await fetchRemote(
    copyDir,
    options.originUrl,
    options.upstreamRef,
    options.signal,
  );
  const [lastRunRaw, offerHave] = await Promise.all([
    execCopyGit(copyDir, ['rev-parse', '--verify', 'refs/droidex/run^{commit}']).then(
      (s) => s.trim(),
      () => '',
    ),
    options.offer?.length
      ? filterExistingCommits(copyDir, options.offer, copyGitEnv(copyDir))
      : Promise.resolve([]),
  ]);
  const lastRun = HEX_HASH.test(lastRunRaw) ? lastRunRaw : undefined;
  const have = lastRun ? [...new Set([...offerHave, lastRun])] : offerHave;
  return { copyDir, have, lastRun, remoteWarning };
}

/**
 * Unpack an optional Git bundle file, switch the project copy to `commit`,
 * clean non-ignored leftovers, and install packages where lock files changed.
 * Install failures are returned rather than thrown so recovery commands can run.
 */
export async function applyProjectSnapshot(options: {
  copiesDir: string;
  projectId: string;
  commit: string;
  bundlePath?: string;
  signal?: AbortSignal;
}): Promise<ApplyProjectSnapshotResult> {
  const commit = assertHash(options.commit, 'snapshot commit');
  const copyDir = await ensureCopyRepo(options.copiesDir, options.projectId);
  if (options.bundlePath) {
    await execCopyGit(
      copyDir,
      ['fetch', '-q', '--no-tags', '--', options.bundlePath, '+refs/droidex/run:refs/droidex/run'],
      { signal: options.signal },
    );
  }
  await execCopyGit(copyDir, ['rev-parse', '--verify', `${commit}^{commit}`]).catch(() => {
    throw new RunError(
      'GIT_FAILED',
      'The project copy is missing the requested snapshot commit. Try running again.',
    );
  });

  await rm(join(copyDir, '.git', 'index.lock'), { force: true });
  await execCopyGit(copyDir, ['update-ref', 'refs/droidex/run', commit]);
  await execCopyGit(copyDir, ['checkout', '-q', '-f', '--detach', commit]);
  await execCopyGit(copyDir, ['clean', '-ffdq']);
  return { copyDir, ...(await syncPackages(copyDir, options.signal)) };
}

async function installLockfile(
  copyDir: string,
  relLock: string,
  stamps: Record<string, string>,
  stampPath: string,
  signal?: AbortSignal,
) {
  const relDir = dirname(relLock);
  const hash = createHash('sha256')
    .update(await readFile(join(copyDir, relLock)))
    .digest('hex');
  if (stamps[relLock] === hash) return {};

  // Forget the old stamp before starting so a half-done install is never treated as finished.
  if (relLock in stamps) {
    stamps[relLock] = '';
    await writeFile(stampPath, `${JSON.stringify(stamps, null, 2)}\n`);
  }
  const result = await runCommand({
    cwd: relDir === '.' ? copyDir : join(copyDir, relDir),
    command: LOCK_COMMANDS[basename(relLock)],
    outputFile: join(copyDir, '.git', 'droidex-install.log'),
    timeoutMs: INSTALL_TIMEOUT_MS,
    signal,
  });
  if (result.stopped && signal?.aborted) return {};
  if (result.exitCode === 0) {
    stamps[relLock] = hash;
    await writeFile(stampPath, `${JSON.stringify(stamps, null, 2)}\n`);
    return { installed: { dir: relDir, durationMs: result.durationMs } };
  }
  if (isNoSpaceError(result.tail)) throw noSpaceError();
  const label = relDir === '.' ? 'project root' : relDir;
  const detail = result.tail.trim().split('\n').slice(-6).join('\n');
  return {
    error: {
      dir: relDir,
      error: result.stopped
        ? `Installing packages in ${label} timed out. Check the network and package manager on this PC.`
        : `Package install failed in ${label} (exited ${String(result.exitCode ?? 'unknown')}).${detail ? `\n${detail}` : ''}`,
    },
  };
}

async function syncPackages(copyDir: string, signal?: AbortSignal) {
  const lockPaths = (await execCopyGit(copyDir, ['ls-files', '-z']))
    .split('\0')
    .filter(
      (rel) =>
        rel &&
        !rel.split('/').includes('node_modules') &&
        Object.hasOwn(LOCK_COMMANDS, basename(rel)),
    )
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));

  const installed: { dir: string; durationMs: number }[] = [];
  const installErrors: { dir: string; error: string }[] = [];
  if (lockPaths.length === 0) return { installed, installErrors };

  const stampPath = join(copyDir, '.git', 'droidex-locks.json');
  let stamps: Record<string, string> = {};
  try {
    const parsed: unknown = JSON.parse(await readFile(stampPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      stamps = Object.fromEntries(
        Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string'),
      );
    }
  } catch {
    // Missing or corrupt stamp file triggers a fresh install check.
  }

  for (const relLock of lockPaths) {
    if (signal?.aborted) break;
    const outcome = await installLockfile(copyDir, relLock, stamps, stampPath, signal);
    if (outcome.installed) installed.push(outcome.installed);
    if (outcome.error) installErrors.push(outcome.error);
  }
  return { installed, installErrors };
}
