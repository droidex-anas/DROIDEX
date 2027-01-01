import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, type WriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { childEnv } from '../childEnv.js';
import { isNoSpaceError, noSpaceError } from './git.js';

const DEFAULT_MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
const TAIL_BYTES = 8 * 1024;

export interface RunCommandOptions {
  cwd: string;
  command: string;
  outputFile: string;
  maxOutputBytes?: number;
  timeoutMs?: number;
  skippedEnv?: boolean;
  signal?: AbortSignal;
  onOutput?: (chunk: string) => void;
}

export interface RunCommandResult {
  exitCode: number | null;
  stopped: boolean;
  tail: string;
  outputFile: string;
  outputTruncated: boolean;
  durationMs: number;
  hint?: string;
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (err) {
    return !(err instanceof Error && 'code' in err && err.code === 'ESRCH');
  }
}

async function stopProcessTree(pid: number | undefined): Promise<void> {
  if (pid === undefined || !groupAlive(pid)) return;
  for (const [sig, waitMs] of [
    ['SIGTERM', 2000],
    ['SIGKILL', 1000],
  ] as const) {
    try {
      process.kill(-pid, sig);
    } catch {
      return;
    }
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline && groupAlive(pid)) {
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    if (!groupAlive(pid)) return;
  }
}

function createOutputSink(
  writer: WriteStream,
  maxBytes: number,
  onOutput?: (chunk: string) => void,
) {
  let writeError: Error | undefined;
  let written = 0;
  let outputTruncated = false;
  let tailBuffer: Buffer = Buffer.alloc(0);
  writer.on('error', (err) => {
    writeError = isNoSpaceError(err) ? noSpaceError() : err;
  });

  return {
    push(chunk: Buffer) {
      const next = tailBuffer.length > 0 ? Buffer.concat([tailBuffer, chunk]) : chunk;
      tailBuffer = next.length > TAIL_BYTES ? next.subarray(next.length - TAIL_BYTES) : next;
      if (!writeError && !outputTruncated) {
        const remaining = maxBytes - written;
        if (chunk.length <= remaining) {
          writer.write(chunk);
          written += chunk.length;
        } else {
          if (remaining > 0) writer.write(chunk.subarray(0, remaining));
          written = maxBytes;
          outputTruncated = true;
          writer.write(`\n[DROIDEX: output truncated at ${String(maxBytes)} bytes]\n`);
        }
      }
      if (onOutput) onOutput(chunk.toString('utf8'));
    },
    async finish() {
      await new Promise<void>((resolve) => {
        writer.end(resolve);
      });
      if (writeError) throw writeError;
      return { tail: tailBuffer.toString('utf8'), outputTruncated };
    },
  };
}

function combineSignal(signal?: AbortSignal, timeoutMs?: number): AbortSignal | undefined {
  if (timeoutMs === undefined) return signal;
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/**
 * Run one command inside a project copy, writing bounded output to a file and
 * returning the exit code plus the output tail. Stopping or command exit ends
 * anything left in the command's process group.
 */
export async function runCommand(options: RunCommandOptions): Promise<RunCommandResult> {
  const startedAt = performance.now();
  const signal = combineSignal(options.signal, options.timeoutMs);

  await mkdir(dirname(options.outputFile), { recursive: true });
  const sink = createOutputSink(
    createWriteStream(options.outputFile),
    options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
    options.onOutput,
  );
  if (signal?.aborted) {
    await sink.finish();
    return {
      exitCode: null,
      stopped: true,
      tail: '',
      outputFile: options.outputFile,
      outputTruncated: false,
      durationMs: Math.round(performance.now() - startedAt),
    };
  }

  const state: { stopped: boolean; stopPromise?: Promise<void> } = { stopped: false };
  const child = spawn(options.command, {
    cwd: options.cwd,
    shell: true,
    detached: true,
    env: { ...childEnv(), CI: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const onAbort = () => {
    if (state.stopped) return;
    state.stopped = true;
    state.stopPromise = stopProcessTree(child.pid);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  child.stdout.on('data', (chunk: Buffer) => {
    sink.push(chunk);
  });
  child.stderr.on('data', (chunk: Buffer) => {
    sink.push(chunk);
  });

  const closed = new Promise<void>((resolve) => {
    child.on('close', () => {
      resolve();
    });
  });
  const outcome = await new Promise<{ exitCode: number | null; error?: Error }>((resolve) => {
    child.on('error', (error) => {
      resolve({ exitCode: null, error });
    });
    child.on('exit', (exitCode) => {
      resolve({ exitCode });
    });
  });

  signal?.removeEventListener('abort', onAbort);
  // Stop any background child left behind in the process group so pipes close and nothing leaks.
  await (state.stopPromise ?? stopProcessTree(child.pid));
  await closed;

  const { tail, outputTruncated } = await sink.finish();
  if (outcome.error && !state.stopped) throw outcome.error;

  const hint =
    !state.stopped &&
    outcome.exitCode !== 0 &&
    options.skippedEnv &&
    !existsSync(join(options.cwd, '.env'))
      ? 'This copy does not include .env files. Add a .env file to this project copy on this PC if the command needs one.'
      : undefined;
  return {
    exitCode: outcome.exitCode,
    stopped: state.stopped,
    tail,
    outputFile: options.outputFile,
    outputTruncated,
    durationMs: Math.round(performance.now() - startedAt),
    hint,
  };
}
