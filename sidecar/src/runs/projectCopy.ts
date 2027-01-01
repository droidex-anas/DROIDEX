import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { childEnv } from '../childEnv.js';
import { HEX_HASH, RunError, assertHash, execGit, isNoSpaceError, noSpaceError } from './git.js';
import { sanitizeOriginUrl } from './snapshot.js';

export interface FetchProjectBaseOptions {
  copiesDir: string;
  projectId: string;
  originUrl?: string;
  upstreamRef?: string;
}

export interface FetchProjectBaseResult {
  copyDir: string;
  have: string[];
  fetchedFromRemote: boolean;
  remoteWarning?: string;
}

export interface ApplyProjectSnapshotOptions {
  copiesDir: string;
  projectId: string;
  commit: string;
  bundle?: string | Readable;
}

export interface InstalledPackageDir {
  dir: string;
  durationMs: number;
}

export interface ApplyProjectSnapshotResult {
  copyDir: string;
  installed: InstalledPackageDir[];
}

interface PackageInstaller {
  command: string;
  args: readonly string[];
}

const LOCK_INSTALLERS: Record<string, PackageInstaller> = {
  'package-lock.json': { command: 'npm', args: ['ci', '--no-audit', '--no-fund'] },
  'pnpm-lock.yaml': { command: 'pnpm', args: ['install', '--frozen-lockfile'] },
  'yarn.lock': { command: 'yarn', args: ['install', '--frozen-lockfile'] },
  'bun.lock': { command: 'bun', args: ['install', '--frozen-lockfile'] },
  'bun.lockb': { command: 'bun', args: ['install', '--frozen-lockfile'] },
};

const SAFE_BRANCH_REF = /^refs\/heads\/[^\s~^:?*[\]\\]+$/;
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;

function projectCopyDir(copiesDir: string, projectId: string): string {
  return join(copiesDir, assertHash(projectId, 'project id'));
}

async function ensureCopyRepo(copiesDir: string, projectId: string): Promise<string> {
  const copyDir = projectCopyDir(copiesDir, projectId);
  if (!existsSync(join(copyDir, '.git'))) {
    await mkdir(copyDir, { recursive: true });
    await execGit(copyDir, ['init', '-q']);
  }
  return copyDir;
}

/**
 * Fetch what the Git remote already has into this PC's copy of the project,
 * then return every commit this copy already holds so the asking PC sends only
 * the missing objects.
 */
export async function fetchProjectBase(
  options: FetchProjectBaseOptions,
): Promise<FetchProjectBaseResult> {
  const copyDir = await ensureCopyRepo(options.copiesDir, options.projectId);
  let fetchedFromRemote = false;
  let remoteWarning: string | undefined;

  const safeUrl = options.originUrl ? sanitizeOriginUrl(options.originUrl) : undefined;
  if (safeUrl) {
    try {
      await execGit(copyDir, [
        'fetch',
        '-q',
        '--no-tags',
        '--',
        safeUrl,
        '+HEAD:refs/droidex/origin/HEAD',
      ]);
      fetchedFromRemote = true;
      if (
        options.upstreamRef &&
        SAFE_BRANCH_REF.test(options.upstreamRef) &&
        !options.upstreamRef.includes('..')
      ) {
        await execGit(copyDir, [
          'fetch',
          '-q',
          '--no-tags',
          '--',
          safeUrl,
          `+${options.upstreamRef}:refs/droidex/origin/upstream`,
        ]).catch(() => undefined);
      }
    } catch (err) {
      if (isNoSpaceError(err)) throw noSpaceError();
      remoteWarning =
        'Could not reach GitHub from this PC. Sending the full project directly instead.';
    }
  }

  const rawRefs = await execGit(copyDir, [
    'for-each-ref',
    '--format=%(objectname)',
    'refs/droidex',
  ]);
  const have = [
    ...new Set(
      rawRefs
        .split('\n')
        .map((s) => s.trim())
        .filter((s) => HEX_HASH.test(s)),
    ),
  ];
  return { copyDir, have, fetchedFromRemote, remoteWarning };
}

/**
 * Unpack an optional Git bundle (from a file path or stream), switch the
 * project copy to `commit`, clean untracked non-ignored leftovers, and install
 * packages only where a lock file changed.
 */
export async function applyProjectSnapshot(
  options: ApplyProjectSnapshotOptions,
): Promise<ApplyProjectSnapshotResult> {
  const commit = assertHash(options.commit, 'snapshot commit');
  const copyDir = await ensureCopyRepo(options.copiesDir, options.projectId);

  if (options.bundle !== undefined) {
    await fetchBundle(copyDir, options.copiesDir, options.projectId, options.bundle);
  }

  try {
    await execGit(copyDir, ['rev-parse', '--verify', `${commit}^{commit}`]);
  } catch {
    throw new RunError(
      'GIT_FAILED',
      'The project copy is missing the requested snapshot commit. Try running again.',
    );
  }

  await execGit(copyDir, ['update-ref', 'refs/droidex/run', commit]);
  await execGit(copyDir, ['checkout', '-q', '-f', '--detach', commit]);
  await execGit(copyDir, ['clean', '-fdq']);

  const installed = await syncPackages(copyDir);
  return { copyDir, installed };
}

async function fetchBundle(
  copyDir: string,
  copiesDir: string,
  projectId: string,
  bundle: string | Readable,
): Promise<void> {
  if (typeof bundle === 'string') {
    await execGit(copyDir, [
      'fetch',
      '-q',
      '--no-tags',
      '--',
      bundle,
      '+refs/droidex/run:refs/droidex/run',
    ]);
    return;
  }

  const tempFile = join(
    copiesDir,
    `.incoming-${projectId}-${String(process.pid)}-${String(Date.now())}.bundle`,
  );
  try {
    await pipeline(bundle, createWriteStream(tempFile));
    await execGit(copyDir, [
      'fetch',
      '-q',
      '--no-tags',
      '--',
      tempFile,
      '+refs/droidex/run:refs/droidex/run',
    ]);
  } catch (err) {
    if (isNoSpaceError(err)) throw noSpaceError();
    throw err;
  } finally {
    await rm(tempFile, { force: true }).catch(() => undefined);
  }
}

async function readStamps(stampPath: string): Promise<Record<string, string>> {
  try {
    const parsed: unknown = JSON.parse(await readFile(stampPath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const result: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === 'string') result[key] = value;
      }
      return result;
    }
  } catch {
    // Missing or unreadable stamp file simply triggers a fresh install check.
  }
  return {};
}

async function syncPackages(copyDir: string): Promise<InstalledPackageDir[]> {
  const trackedRaw = await execGit(copyDir, ['ls-files', '-z']);
  const lockPaths = trackedRaw
    .split('\0')
    .filter((rel) => {
      if (!rel || rel.split('/').includes('node_modules')) return false;
      return Object.prototype.hasOwnProperty.call(LOCK_INSTALLERS, basename(rel));
    })
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));

  if (lockPaths.length === 0) return [];

  const stampPath = join(copyDir, '.git', 'droidex-locks.json');
  const stamps = await readStamps(stampPath);
  const installed: InstalledPackageDir[] = [];

  for (const relLock of lockPaths) {
    const installer = LOCK_INSTALLERS[basename(relLock)];
    const relDir = dirname(relLock);
    const pkgDir = relDir === '.' ? copyDir : join(copyDir, relDir);
    const hash = createHash('sha256')
      .update(await readFile(join(copyDir, relLock)))
      .digest('hex');

    if (stamps[relLock] === hash) {
      continue;
    }

    const startedAt = performance.now();
    await runInstall(pkgDir, relDir === '.' ? 'project root' : relDir, installer);
    stamps[relLock] = hash;
    await writeFile(stampPath, `${JSON.stringify(stamps, null, 2)}\n`, 'utf8');
    installed.push({ dir: relDir, durationMs: Math.round(performance.now() - startedAt) });
  }

  return installed;
}

function runInstall(cwd: string, label: string, installer: PackageInstaller): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(installer.command, [...installer.args], {
      cwd,
      env: { ...childEnv(), CI: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let tail = '';
    let settled = false;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    };

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(
        new RunError(
          'INSTALL_FAILED',
          `Installing packages in ${label} timed out. Check the network and package manager on this PC.`,
        ),
      );
    }, INSTALL_TIMEOUT_MS);

    const onChunk = (chunk: Buffer) => {
      tail = (tail + chunk.toString('utf8')).slice(-2000);
    };
    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);

    child.on('error', (err) => {
      if (isNoSpaceError(err)) {
        finish(noSpaceError());
        return;
      }
      finish(
        new RunError(
          'INSTALL_FAILED',
          `Could not run ${installer.command} in ${label}: ${err.message}. Make sure ${installer.command} is installed on this PC.`,
        ),
      );
    });

    child.on('close', (code) => {
      if (code === 0) {
        finish();
        return;
      }
      if (isNoSpaceError(tail)) {
        finish(noSpaceError());
        return;
      }
      const detail = tail.trim().split('\n').slice(-6).join('\n');
      finish(
        new RunError(
          'INSTALL_FAILED',
          `Package install failed in ${label} (${installer.command} exited ${String(code ?? 'unknown')}). Check the lock file and runtime version on this PC.${detail ? `\n${detail}` : ''}`,
        ),
      );
    });
  });
}
