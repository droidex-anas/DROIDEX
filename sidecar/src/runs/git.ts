import { spawn } from 'node:child_process';
import { childEnv } from '../childEnv.js';
import { errMsg } from '../errors.js';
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
const GIT_LIMIT_MS = 120_000;
const GIT_KILL_GRACE_MS = 2_000;

export function assertHash(value: string, label: string): string {
  if (!HEX_HASH.test(value)) throw new RunError('INVALID_INPUT', `Invalid ${label}.`);
  return value;
}

export function isNoSpaceError(error: unknown): boolean {
  if (error instanceof RunError && error.code === 'NO_SPACE') return true;
  if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOSPC') return true;
  return /no space left on device|ENOSPC/i.test(errMsg(error));
}

export const noSpaceError = () =>
  new RunError('NO_SPACE', 'There is no disk space left on this PC. Free up space and try again.');

export function execGit(
  cwd: string,
  args: readonly string[],
  {
    env,
    input,
    signal,
  }: { env?: Record<string, string>; input?: Buffer | string; signal?: AbortSignal } = {},
): Promise<string> {
  if (signal?.aborted) {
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
        ...env,
      },
      detached: true,
      windowsHide: true,
    });
    child.on('error', (error) => {
      reject(new RunError('GIT_FAILED', error.message));
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stopReason = '';
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const signalGroup = (value: 'SIGTERM' | 'SIGKILL') => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, value);
      } catch {
        // Already exited.
      }
    };
    const ended = AbortSignal.any([AbortSignal.timeout(GIT_LIMIT_MS), ...(signal ? [signal] : [])]);
    const onEnd = () => {
      stopReason = signal?.aborted ? 'The operation was aborted.' : 'Git command timed out.';
      signalGroup('SIGTERM');
      killTimer = setTimeout(() => {
        signalGroup('SIGKILL');
        // A process that left the group may hold these open.
        child.stdout.destroy();
        child.stderr.destroy();
      }, GIT_KILL_GRACE_MS);
    };
    ended.addEventListener('abort', onEnd, { once: true });

    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
    child.on('close', (code) => {
      ended.removeEventListener('abort', onEnd);
      clearTimeout(killTimer);
      if (code === 0 && !stopReason) {
        resolve(Buffer.concat(stdout).toString('utf8'));
        return;
      }
      const detail =
        stopReason ||
        Buffer.concat(stderr).toString('utf8').trim() ||
        `git exited with ${String(code ?? 'a signal')}`;
      reject(isNoSpaceError(detail) ? noSpaceError() : new RunError('GIT_FAILED', detail));
    });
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
