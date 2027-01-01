import { spawn } from 'node:child_process';
import { childEnv } from '../childEnv.js';
import { HOOKS_OFF } from '../gitWorktrees.js';

export type RunErrorCode =
  | 'NOT_GIT_REPO'
  | 'NO_COMMIT'
  | 'SHALLOW_REPO'
  | 'NO_SPACE'
  | 'INVALID_INPUT'
  | 'GIT_FAILED';

export class RunError extends Error {
  readonly code: RunErrorCode;
  constructor(code: RunErrorCode, message: string) {
    super(message);
    this.name = 'RunError';
    this.code = code;
  }
}

export const HEX_HASH = /^[0-9a-f]{40,64}$/;
export const SAFE_BRANCH_REF = /^refs\/heads\/[^\s~^:?*[\]\\]+$/;
const MAX_GIT_BUFFER = 32 * 1024 * 1024;

export function assertHash(value: string, label: string): string {
  if (!HEX_HASH.test(value)) throw new RunError('INVALID_INPUT', `Invalid ${label}.`);
  return value;
}

export function isNoSpaceError(error: unknown): boolean {
  if (error instanceof RunError && error.code === 'NO_SPACE') return true;
  if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOSPC') return true;
  return /no space left on device|ENOSPC/i.test(
    error instanceof Error ? error.message : String(error),
  );
}

export const noSpaceError = () =>
  new RunError('NO_SPACE', 'There is no disk space left on this PC. Free up space and try again.');

function signalGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, 'SIGTERM');
      return;
    } catch {
      // Try direct pid if process group already ended.
    }
  }
}

export function execGit(
  cwd: string,
  args: readonly string[],
  options: {
    env?: Record<string, string>;
    input?: Buffer | string;
    timeoutMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<string> {
  if (options.signal?.aborted) {
    return Promise.reject(new RunError('GIT_FAILED', 'The operation was aborted.'));
  }
  return new Promise((resolve, reject) => {
    // Detached removes any controlling terminal so SSH cannot prompt on /dev/tty.
    const child = spawn('git', ['-C', cwd, '--literal-pathspecs', ...HOOKS_OFF, ...args], {
      env: {
        ...childEnv(),
        GIT_TERMINAL_PROMPT: '0',
        GIT_ASKPASS: '',
        SSH_ASKPASS: '',
        SSH_ASKPASS_REQUIRE: 'never',
        ...options.env,
      },
      detached: true,
      stdio: [options.input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let abortReason = '';

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (!err) {
        resolve(Buffer.concat(stdoutChunks).toString('utf8'));
        return;
      }
      const detail =
        abortReason || Buffer.concat(stderrChunks).toString('utf8').trim() || err.message;
      reject(
        isNoSpaceError(err) || isNoSpaceError(detail)
          ? noSpaceError()
          : new RunError('GIT_FAILED', detail),
      );
    };
    const stopWith = (reason: string) => {
      if (!abortReason) abortReason = reason;
      signalGroup(child.pid);
    };
    const onAbort = () => {
      stopWith('The operation was aborted.');
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      stopWith('Git command timed out.');
    }, options.timeoutMs ?? 120_000);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_GIT_BUFFER) {
        stopWith('Git command output exceeded buffer limit.');
        return;
      }
      stdoutChunks.push(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= MAX_GIT_BUFFER) stderrChunks.push(chunk);
    });
    child.on('error', finish);
    child.on('close', (code, sig) => {
      finish(
        code === 0 && !abortReason
          ? undefined
          : new Error(`git exited with ${String(code ?? sig ?? 'error')}`),
      );
    });
    if (options.input !== undefined && child.stdin) {
      child.stdin.on('error', () => undefined);
      child.stdin.end(options.input);
    }
  });
}

export async function filterExistingCommits(
  repoDir: string,
  candidates: readonly string[],
  env?: Record<string, string>,
): Promise<string[]> {
  const valid = [...new Set(candidates.filter((id) => HEX_HASH.test(id)))];
  if (valid.length === 0) return [];
  const raw = await execGit(repoDir, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], {
    env,
    input: `${valid.join('\n')}\n`,
  });
  return raw
    .split('\n')
    .map((line) => line.trim().split(' '))
    .filter(([oid, kind]) => kind === 'commit' && Boolean(oid) && HEX_HASH.test(oid))
    .map(([oid]) => oid);
}
