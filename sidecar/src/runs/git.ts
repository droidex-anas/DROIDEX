import { execFile } from 'node:child_process';
import { childEnv } from '../childEnv.js';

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

export function assertHash(value: string, label: string): string {
  if (!HEX_HASH.test(value)) throw new RunError('INVALID_INPUT', `Invalid ${label}.`);
  return value;
}

export function isNoSpaceError(error: unknown): boolean {
  if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOSPC') return true;
  return /no space left on device|ENOSPC/i.test(
    error instanceof Error ? error.message : String(error),
  );
}

export const noSpaceError = () =>
  new RunError('NO_SPACE', 'There is no disk space left on this PC. Free up space and try again.');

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
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      ['-C', cwd, ...args],
      {
        env: { ...childEnv(), GIT_TERMINAL_PROMPT: '0', ...options.env },
        maxBuffer: 32 * 1024 * 1024,
        timeout: options.timeoutMs ?? 120_000,
        signal: options.signal,
      },
      (err, stdout, stderr) => {
        if (!err) {
          resolve(stdout);
          return;
        }
        const detail = stderr.trim() || err.message;
        reject(
          isNoSpaceError(err) || isNoSpaceError(detail)
            ? noSpaceError()
            : new RunError('GIT_FAILED', detail),
        );
      },
    );
    if (options.input !== undefined && child.stdin) {
      child.stdin.on('error', () => undefined);
      child.stdin.end(options.input);
    }
  });
}

export async function filterExistingCommits(
  repoDir: string,
  candidates: readonly string[],
): Promise<string[]> {
  const valid = [...new Set(candidates.filter((id) => HEX_HASH.test(id)))];
  if (valid.length === 0) return [];
  const raw = await execGit(repoDir, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], {
    input: `${valid.join('\n')}\n`,
  });
  return raw
    .split('\n')
    .map((line) => line.trim().split(' '))
    .filter(([oid, kind]) => kind === 'commit' && Boolean(oid) && HEX_HASH.test(oid))
    .map(([oid]) => oid);
}
