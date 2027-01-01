import { spawn } from 'node:child_process';
import { childEnv } from '../childEnv.js';
import { HOOKS_OFF } from '../gitWorktrees.js';

/** A failure in words for the user, which trying again does not change. */
export class RunError extends Error {}

export const HEX_HASH = /^[0-9a-f]{40,64}$/;
/** Where a bundle holds its commit, and a project copy the one it last ran. */
export const RUN_REF = 'refs/droidex/run';
const GIT_LIMIT_MS = 120_000;
const GIT_KILL_GRACE_MS = 2_000;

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
    return Promise.reject(new Error('The operation was aborted.'));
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
    child.on('error', reject);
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
      reject(new Error(detail));
    });
  });
}
