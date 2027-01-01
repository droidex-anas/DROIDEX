import { spawn } from 'node:child_process';
import { childEnv } from '../childEnv.js';

export type RunErrorCode =
  | 'NOT_GIT_REPO'
  | 'NO_COMMIT'
  | 'GITHUB_UNREACHABLE'
  | 'NO_SPACE'
  | 'INSTALL_FAILED'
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
const MAX_TEXT_BYTES = 32 * 1024 * 1024;
const DEFAULT_GIT_TIMEOUT_MS = 120_000;

export function assertHash(value: string, label: string): string {
  if (!HEX_HASH.test(value)) {
    throw new RunError('INVALID_INPUT', `Invalid ${label}.`);
  }
  return value;
}

export function isNoSpaceError(error: unknown): boolean {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOSPC') {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /no space left on device|ENOSPC/i.test(message);
}

export function noSpaceError(): RunError {
  return new RunError(
    'NO_SPACE',
    'There is no disk space left on this PC. Free up space and try again.',
  );
}

export interface ExecGitOptions {
  env?: Record<string, string>;
  input?: Buffer | string;
  timeoutMs?: number;
}

export function execGit(
  cwd: string,
  args: readonly string[],
  options: ExecGitOptions = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-C', cwd, ...args], {
      env: { ...childEnv(), GIT_TERMINAL_PROMPT: '0', ...options.env },
      stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let settled = false;

    const finish = (err?: Error, stdout?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(stdout ?? '');
    };

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(new RunError('GIT_FAILED', `Git command timed out: git ${args[0] ?? ''}.`));
    }, options.timeoutMs ?? DEFAULT_GIT_TIMEOUT_MS);

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_TEXT_BYTES) {
        child.kill('SIGKILL');
        finish(new RunError('GIT_FAILED', 'Git output exceeded the text buffer limit.'));
        return;
      }
      stdoutChunks.push(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrChunks.length < 64) stderrChunks.push(chunk);
    });
    child.on('error', (err) => {
      finish(isNoSpaceError(err) ? noSpaceError() : new RunError('GIT_FAILED', err.message));
    });
    child.on('close', (code) => {
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
      if (code === 0) {
        finish(undefined, Buffer.concat(stdoutChunks).toString('utf8'));
        return;
      }
      if (isNoSpaceError(stderr)) {
        finish(noSpaceError());
        return;
      }
      finish(
        new RunError(
          'GIT_FAILED',
          stderr || `git ${args[0] ?? ''} exited with code ${String(code ?? 'unknown')}.`,
        ),
      );
    });

    if (options.input !== undefined && child.stdin) {
      child.stdin.on('error', () => {
        // Ignore EPIPE when git exits early; the close handler reports the real error.
      });
      child.stdin.end(options.input);
    }
  });
}
