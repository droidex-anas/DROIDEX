import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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

async function ensureCopyRepo(copiesDir: string, projectId: string): Promise<string> {
  const copyDir = join(copiesDir, assertHash(projectId, 'project id'));
  if (!existsSync(join(copyDir, '.git'))) {
    await mkdir(copyDir, { recursive: true });
    await execGit(copyDir, ['init', '-q']);
  }
  return copyDir;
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
    await execGit(
      copyDir,
      ['fetch', '-q', '--no-tags', '--', safeUrl, '+HEAD:refs/droidex/origin/HEAD'],
      opts,
    );
    if (upstreamRef && SAFE_BRANCH_REF.test(upstreamRef) && !upstreamRef.includes('..')) {
      await execGit(
        copyDir,
        ['fetch', '-q', '--no-tags', '--', safeUrl, `+${upstreamRef}:refs/droidex/origin/upstream`],
        opts,
      ).catch(() => undefined);
    }
    return undefined;
  } catch (err) {
    if (signal?.aborted || (err instanceof RunError && err.code === 'NO_SPACE')) throw err;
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
    execGit(copyDir, ['rev-parse', '--verify', 'refs/droidex/run^{commit}']).then(
      (s) => s.trim(),
      () => '',
    ),
    options.offer?.length ? filterExistingCommits(copyDir, options.offer) : Promise.resolve([]),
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
    await execGit(
      copyDir,
      ['fetch', '-q', '--no-tags', '--', options.bundlePath, '+refs/droidex/run:refs/droidex/run'],
      { signal: options.signal },
    );
  }
  await execGit(copyDir, ['rev-parse', '--verify', `${commit}^{commit}`]).catch(() => {
    throw new RunError(
      'GIT_FAILED',
      'The project copy is missing the requested snapshot commit. Try running again.',
    );
  });

  await rm(join(copyDir, '.git', 'index.lock'), { force: true });
  await execGit(copyDir, ['update-ref', 'refs/droidex/run', commit]);
  await execGit(copyDir, ['checkout', '-q', '-f', '--detach', commit]);
  await execGit(copyDir, ['clean', '-fdq']);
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
  const lockPaths = (await execGit(copyDir, ['ls-files', '-z']))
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
