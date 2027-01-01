import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { readJson } from '../jsonFiles.js';
import { HEX_HASH, RUN_REF, RunError, execGit } from './git.js';
import { runCommand } from './runWorker.js';

export interface ApplyProjectSnapshotResult {
  copyDir: string;
  installErrors: { dir: string; error: string }[];
}

const LOCK_COMMANDS: Record<string, string> = {
  'package-lock.json': 'npm ci --no-audit --no-fund',
  'pnpm-lock.yaml': 'pnpm install --frozen-lockfile',
  'yarn.lock': 'yarn install --frozen-lockfile',
  'bun.lock': 'bun install --frozen-lockfile',
  'bun.lockb': 'bun install --frozen-lockfile',
};
/** The hash of each lock file whose packages are installed. */
const lockStamps = z.record(z.string());
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;

/** Names the copy's own .git, so a damaged one never makes Git use a project around it. */
const copyGitEnv = (copyDir: string) => ({
  GIT_DIR: join(copyDir, '.git'),
  GIT_WORK_TREE: copyDir,
});

const execCopyGit = (copyDir: string, args: readonly string[], signal?: AbortSignal) =>
  execGit(copyDir, args, { env: copyGitEnv(copyDir), signal });

/** The commit of the last run here. None in a new or damaged copy, which the next run makes anew. */
export async function lastRunIn(copyDir: string): Promise<string | undefined> {
  try {
    await execCopyGit(copyDir, ['ls-files', '--', '.droidex-check']);
    return (await execCopyGit(copyDir, ['rev-parse', '--verify', `${RUN_REF}^{commit}`])).trim();
  } catch {
    return undefined;
  }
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
  const { commit, signal } = options;
  const copyDir = join(options.copiesDir, options.projectId);
  if (!(await lastRunIn(copyDir))) {
    // Only .git is made anew, which keeps node_modules and other ignored files.
    await rm(join(copyDir, '.git'), { recursive: true, force: true });
    await mkdir(copyDir, { recursive: true });
    await execCopyGit(copyDir, ['init', '-q']);
  }
  // A hard kill leaves these behind.
  for (const lock of ['index.lock', 'HEAD.lock', `${RUN_REF}.lock`])
    await rm(join(copyDir, '.git', lock), { force: true });
  if (options.bundlePath) {
    await execCopyGit(
      copyDir,
      ['fetch', '-q', '--no-tags', '--', options.bundlePath, `+${RUN_REF}:${RUN_REF}`],
      signal,
    );
  }
  await execCopyGit(copyDir, ['rev-parse', '--verify', `${commit}^{commit}`]).catch(() => {
    throw new RunError(
      'The project copy is missing the requested snapshot commit. Try running again.',
    );
  });

  await execCopyGit(copyDir, ['update-ref', RUN_REF, commit]);
  await execCopyGit(copyDir, ['checkout', '-q', '-f', '--detach', commit]);
  await execCopyGit(copyDir, ['clean', '-ffdq']);
  return { copyDir, ...(await syncPackages(copyDir, signal)) };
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
  if (stamps[relLock] === hash) return undefined;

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
  if (result.exitCode === 0) {
    stamps[relLock] = hash;
    await writeFile(stampPath, `${JSON.stringify(stamps, null, 2)}\n`);
    return undefined;
  }
  const label = relDir === '.' ? 'project root' : relDir;
  const detail = result.tail.trim().split('\n').slice(-6).join('\n');
  return {
    dir: relDir,
    error: result.stopped
      ? `Installing packages in ${label} timed out. Check the network and package manager on that PC.`
      : `Package install on that PC failed in ${label} (exited ${String(result.exitCode ?? 'unknown')}).${detail ? `\n${detail}` : ''}`,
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
    .sort((a, b) => a.split('/').length - b.split('/').length);

  const installErrors: { dir: string; error: string }[] = [];
  if (lockPaths.length === 0) return { installErrors };

  const stampPath = join(copyDir, '.git', 'droidex-locks.json');
  let stamps: z.infer<typeof lockStamps> = {};
  try {
    stamps = lockStamps.parse(readJson(stampPath));
  } catch {
    // Missing or corrupt stamp file triggers a fresh install check.
  }

  for (const relLock of lockPaths) {
    const installError = await installLockfile(copyDir, relLock, stamps, stampPath, signal);
    if (installError) installErrors.push(installError);
  }
  return { installErrors };
}
