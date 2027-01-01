import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { createWriteStream, existsSync, type WriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Readable } from 'node:stream';
import { childEnv } from '../childEnv.js';
import { killProcessTree } from '../processes/processTermination.js';
import {
  defaultCommandRunner,
  descendantsOf,
  listProcesses,
  sameProcess,
  tolerantCommandRunner,
  type ProcessRecord,
} from '../processes/processTree.js';
import { isNoSpaceError, noSpaceError } from './git.js';

const DEFAULT_MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
export const TAIL_BYTES = 8 * 1024;
const STREAM_CLOSE_GRACE_MS = 200;

export interface RunCommandOptions {
  cwd: string;
  command: string;
  outputFile: string;
  maxOutputBytes?: number;
  timeoutMs?: number;
  skippedEnv?: boolean;
  signal?: AbortSignal;
  onOutput?: (chunk: string) => void;
  onStart?: (pid: number) => void;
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

async function groupPids(pgid: number): Promise<number[]> {
  if (!groupAlive(pgid)) return [];
  const stdout = await defaultCommandRunner('ps', ['-axo', 'pgid=,pid=']).catch(() => '');
  return stdout
    .split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s*$/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null && Number(m[1]) === pgid)
    .map((m) => Number(m[2]));
}

async function terminateRun(pid: number | undefined): Promise<void> {
  if (pid === undefined) return;
  const deps = {
    listProcesses: (sig?: AbortSignal) => listProcesses(defaultCommandRunner, Date.now, sig),
    kill: (targetPid: number, sig: 'SIGTERM' | 'SIGKILL') => {
      process.kill(targetPid, sig);
    },
    scheduleKillPoll: (cb: () => void, ms: number) => {
      const timer = setTimeout(cb, ms);
      return {
        cancel: () => {
          clearTimeout(timer);
        },
      };
    },
    now: Date.now,
  };
  try {
    const [table, pgidPids] = await Promise.all([deps.listProcesses(), groupPids(pid)]);
    const byPid = new Map(table.map((row) => [row.pid, row]));
    const seeds = [...new Set([pid, ...pgidPids])]
      .map((id) => byPid.get(id))
      .filter((row): row is ProcessRecord => row !== undefined);
    const seedPids = seeds.map((row) => row.pid);
    const rows = [
      ...new Map([...seeds, ...descendantsOf(table, seedPids)].map((r) => [r.pid, r])).values(),
    ];
    if (rows.length > 0) await killProcessTree(rows, deps);
  } catch {
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, 'SIGKILL');
      } catch {
        // Already exited.
      }
    }
  }
}

/** Ends a command that outlived a crash of DROIDEX, unless its process ID now belongs to another. */
export async function endLeftover(left: Pick<ProcessRecord, 'pid' | 'startedAt'>): Promise<void> {
  const table = await listProcesses(tolerantCommandRunner, Date.now);
  const observed = table.find(({ pid }) => pid === left.pid);
  if (sameProcess(left, observed)) await terminateRun(left.pid);
}

async function waitForClose(
  closed: Promise<void>,
  child: ChildProcessByStdio<null, Readable, Readable>,
  graceMs: number,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = await Promise.race([
    closed.then(() => true),
    new Promise<boolean>((resolve) => {
      timer = setTimeout(() => {
        resolve(false);
      }, graceMs);
    }),
  ]);
  clearTimeout(timer);
  if (!done) {
    child.stdout.destroy();
    child.stderr.destroy();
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
 * returning the exit code plus the output tail. Stop and timeout end all
 * descendants (even in other process groups), normal exit ends any process left
 * in the command's group, and output streams close after a short grace period.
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
  if (child.pid !== undefined) options.onStart?.(child.pid);
  const onAbort = () => {
    if (state.stopped) return;
    state.stopped = true;
    state.stopPromise = terminateRun(child.pid);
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
  if (state.stopPromise) {
    await state.stopPromise;
  } else if (child.pid !== undefined && groupAlive(child.pid)) {
    await terminateRun(child.pid);
  }
  await waitForClose(closed, child, STREAM_CLOSE_GRACE_MS);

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
