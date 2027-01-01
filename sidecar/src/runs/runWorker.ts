import { execFile, spawn } from 'node:child_process';
import { createWriteStream, existsSync, type WriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { childEnv } from '../childEnv.js';
import { isNoSpaceError, noSpaceError } from './git.js';

const execFileAsync = promisify(execFile);

const DEFAULT_MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
const DEFAULT_TAIL_BYTES = 8 * 1024;
const STOP_GRACE_MS = 2000;
const STOP_POLL_MS = 50;

export interface RunCommandOptions {
  cwd: string;
  command: string;
  outputFile: string;
  maxOutputBytes?: number;
  tailBytes?: number;
  env?: Record<string, string>;
  signal?: AbortSignal;
  onOutput?: (chunk: string) => void;
}

export interface RunCommandResult {
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stopped: boolean;
  tail: string;
  outputFile: string;
  outputBytes: number;
  outputTruncated: boolean;
  durationMs: number;
  hint?: string;
}

const MISSING_ENV_PATTERNS = [
  /\.env\b/i,
  /\b(?:missing|required|unset|undefined)\b.{0,40}\b(?:env(?:ironment)?\s*var(?:iable)?|process\.env)/i,
  /\b(?:env(?:ironment)?\s*var(?:iable)?|process\.env\.[A-Z0-9_]+)\b.{0,40}\b(?:missing|required|not set|undefined|empty)/i,
  /\b(?:API_KEY|DATABASE_URL|SECRET_KEY|ACCESS_TOKEN|PRIVATE_KEY)\b.{0,40}\b(?:missing|required|not set|undefined)/i,
];

function detectMissingEnvHint(cwd: string, tail: string): string | undefined {
  if (existsSync(join(cwd, '.env'))) return undefined;
  if (!MISSING_ENV_PATTERNS.some((pattern) => pattern.test(tail))) return undefined;
  return 'This copy does not include .env files. If the command needs one, add a .env file to this project copy on this PC and run again.';
}

function isProcessGroupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (err) {
    return !(err instanceof Error && 'code' in err && err.code === 'ESRCH');
  }
}

function signalProcessGroup(pid: number, sig: 'SIGTERM' | 'SIGKILL'): void {
  try {
    process.kill(-pid, sig);
  } catch (err) {
    if (!(err instanceof Error && 'code' in err && err.code === 'ESRCH')) throw err;
  }
}

async function stopProcessTree(pid: number | undefined): Promise<void> {
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    await execFileAsync('taskkill', ['/pid', String(pid), '/T', '/F']).catch(() => undefined);
    return;
  }

  signalProcessGroup(pid, 'SIGTERM');
  const deadline = Date.now() + STOP_GRACE_MS;
  while (Date.now() < deadline && isProcessGroupAlive(pid)) {
    await new Promise<void>((resolve) => setTimeout(resolve, STOP_POLL_MS));
  }
  if (isProcessGroupAlive(pid)) {
    signalProcessGroup(pid, 'SIGKILL');
    const killDeadline = Date.now() + 1000;
    while (Date.now() < killDeadline && isProcessGroupAlive(pid)) {
      await new Promise<void>((resolve) => setTimeout(resolve, STOP_POLL_MS));
    }
  }
}

interface OutputSink {
  push(chunk: Buffer): void;
  finish(): Promise<{ tail: string; outputBytes: number; outputTruncated: boolean }>;
}

function createOutputSink(
  writer: WriteStream,
  maxOutputBytes: number,
  tailBytes: number,
  onOutput?: (chunk: string) => void,
): OutputSink {
  let writeError: Error | undefined;
  writer.on('error', (err) => {
    writeError = isNoSpaceError(err) ? noSpaceError() : err;
  });

  let outputBytes = 0;
  let outputTruncated = false;
  let tailBuffer: Buffer = Buffer.alloc(0);

  return {
    push(chunk: Buffer) {
      if (tailBytes > 0) {
        const combined = tailBuffer.length > 0 ? Buffer.concat([tailBuffer, chunk]) : chunk;
        tailBuffer =
          combined.length > tailBytes ? combined.subarray(combined.length - tailBytes) : combined;
      }

      if (!writeError && !outputTruncated) {
        const remaining = maxOutputBytes - outputBytes;
        if (chunk.length <= remaining) {
          writer.write(chunk);
          outputBytes += chunk.length;
        } else {
          if (remaining > 0) {
            writer.write(chunk.subarray(0, remaining));
            outputBytes += remaining;
          }
          outputTruncated = true;
          writer.write(`\n[DROIDEX: output truncated at ${String(maxOutputBytes)} bytes]\n`);
        }
      }

      if (onOutput) onOutput(chunk.toString('utf8'));
    },
    async finish() {
      await new Promise<void>((resolve) => {
        writer.end(resolve);
      });
      if (writeError) throw writeError;
      return { tail: tailBuffer.toString('utf8'), outputBytes, outputTruncated };
    },
  };
}

/**
 * Run one user command inside a project copy, writing full output to a bounded
 * file and returning the exit code plus the tail of the output. Aborting
 * `signal` stops the command and every process it started.
 */
export async function runCommand(options: RunCommandOptions): Promise<RunCommandResult> {
  const startedAt = performance.now();
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const tailBytes = options.tailBytes ?? DEFAULT_TAIL_BYTES;

  await mkdir(dirname(options.outputFile), { recursive: true });
  const sink = createOutputSink(
    createWriteStream(options.outputFile),
    maxOutputBytes,
    tailBytes,
    options.onOutput,
  );

  if (options.signal?.aborted) {
    await sink.finish();
    return {
      exitCode: null,
      signal: null,
      stopped: true,
      tail: '',
      outputFile: options.outputFile,
      outputBytes: 0,
      outputTruncated: false,
      durationMs: Math.round(performance.now() - startedAt),
    };
  }

  const state: { stopped: boolean; stopPromise?: Promise<void> } = { stopped: false };
  const child = spawn(options.command, {
    cwd: options.cwd,
    shell: true,
    // Start a dedicated process group on POSIX so stopping kills the whole tree.
    detached: process.platform !== 'win32',
    env: { ...childEnv(), CI: '1', ...options.env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  const onAbort = () => {
    if (state.stopped) return;
    state.stopped = true;
    state.stopPromise = stopProcessTree(child.pid);
  };
  options.signal?.addEventListener('abort', onAbort, { once: true });

  child.stdout.on('data', (chunk: Buffer) => {
    sink.push(chunk);
  });
  child.stderr.on('data', (chunk: Buffer) => {
    sink.push(chunk);
  });

  const outcome = await new Promise<{
    exitCode: number | null;
    signal: NodeJS.Signals | null;
    error?: Error;
  }>((resolve) => {
    child.on('error', (error) => {
      resolve({ exitCode: null, signal: null, error });
    });
    child.on('close', (exitCode, signal) => {
      resolve({ exitCode, signal });
    });
  });

  options.signal?.removeEventListener('abort', onAbort);
  if (state.stopPromise) await state.stopPromise;

  const { tail, outputBytes, outputTruncated } = await sink.finish();
  if (outcome.error && !state.stopped) throw outcome.error;

  const hint =
    !state.stopped && outcome.exitCode !== 0 ? detectMissingEnvHint(options.cwd, tail) : undefined;

  return {
    exitCode: outcome.exitCode,
    signal: outcome.signal,
    stopped: state.stopped,
    tail,
    outputFile: options.outputFile,
    outputBytes,
    outputTruncated,
    durationMs: Math.round(performance.now() - startedAt),
    hint,
  };
}
