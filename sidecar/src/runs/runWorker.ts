import { spawn } from 'node:child_process';
import { createWriteStream, type WriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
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

const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
export const TAIL_BYTES = 8 * 1024;
const STREAM_CLOSE_GRACE_MS = 200;

export interface RunCommandOptions {
  cwd: string;
  command: string;
  outputFile: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  onStart?: (pid: number) => void;
}

export interface RunCommandResult {
  exitCode: number | null;
  stopped: boolean;
  tail: string;
  outputTruncated: boolean;
  durationMs: number;
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

const processes = {
  listProcesses: (signal?: AbortSignal) => listProcesses(defaultCommandRunner, Date.now, signal),
  kill: (pid: number, signal: 'SIGTERM' | 'SIGKILL') => {
    process.kill(pid, signal);
  },
  scheduleKillPoll: setTimeout,
  now: Date.now,
};

/** Ends the command's shell, its process group and everything these started. */
async function terminateRun(pid: number): Promise<void> {
  try {
    const [table, group] = await Promise.all([
      processes.listProcesses(),
      tolerantCommandRunner('pgrep', ['-g', String(pid)]).catch(() => ''),
    ]);
    const pids = new Set([pid, ...group.split('\n').filter(Boolean).map(Number)]);
    const own = table.filter((row) => pids.has(row.pid));
    await killProcessTree([...own, ...descendantsOf(table, pids)], processes);
  } catch {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // Already exited.
    }
  }
}

/** Ends a command that outlived a crash of DROIDEX, unless its process ID now belongs to another. */
export async function endLeftover(left: Pick<ProcessRecord, 'pid' | 'startedAt'>): Promise<void> {
  const table = await listProcesses(tolerantCommandRunner, Date.now);
  const observed = table.find(({ pid }) => pid === left.pid);
  if (sameProcess(left, observed)) await terminateRun(left.pid);
}

function createOutputSink(writer: WriteStream) {
  let writeError: Error | undefined;
  let written = 0;
  let tail: Buffer = Buffer.alloc(0);
  writer.on('error', (error) => {
    writeError = isNoSpaceError(error) ? noSpaceError() : error;
  });

  return {
    push: (chunk: Buffer) => {
      tail = Buffer.concat([tail, chunk]).subarray(-TAIL_BYTES);
      if (written < MAX_OUTPUT_BYTES) writer.write(chunk.subarray(0, MAX_OUTPUT_BYTES - written));
      written += chunk.length;
    },
    finish: async () => {
      await new Promise<void>((resolve) => {
        writer.end(resolve);
      });
      if (writeError) throw writeError;
      return { tail: tail.toString('utf8'), outputTruncated: written > MAX_OUTPUT_BYTES };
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
  signal?.throwIfAborted();
  const sink = createOutputSink(createWriteStream(options.outputFile));
  const child = spawn(options.command, {
    cwd: options.cwd,
    shell: true,
    detached: true,
    env: { ...childEnv(), CI: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const { pid } = child;
  if (pid !== undefined) options.onStart?.(pid);
  let stopping: Promise<void> | undefined;
  const onAbort = () => {
    if (pid !== undefined) stopping = terminateRun(pid);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
  child.stdout.on('data', sink.push);
  child.stderr.on('data', sink.push);
  const closed = new Promise((resolve) => child.on('close', resolve));

  let failure: Error | undefined;
  const exitCode = await new Promise<number | null>((resolve) => {
    child.on('exit', resolve);
    child.on('error', (error) => {
      failure = error;
      resolve(null);
    });
  });
  signal?.removeEventListener('abort', onAbort);
  if (stopping) await stopping;
  else if (pid !== undefined && groupAlive(pid)) await terminateRun(pid);
  // A process that left the group may hold the output open.
  await Promise.race([closed, delay(STREAM_CLOSE_GRACE_MS)]);
  child.stdout.destroy();
  child.stderr.destroy();
  const output = await sink.finish();
  if (failure) throw failure;

  return {
    exitCode,
    stopped: stopping !== undefined,
    ...output,
    durationMs: Math.round(performance.now() - startedAt),
  };
}
