import { EventEmitter, once } from 'node:events';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { z } from 'zod';
import { errMsg } from '../errors.js';
import { RunError } from './git.js';
import { applyProjectSnapshot, lastRunIn, listProjectCopies } from './projectCopy.js';
import { RunFolders, isOver, runKey } from './runHostStore.js';
import {
  NO_RESULT,
  RUN_CALLS,
  fileSize,
  keyedQueue,
  parseRunCall,
  readPart,
  type HostRun,
  type RunCall,
  type RunHandler,
  type RunHandlers,
  type RunResult,
  type RunState,
} from './runLink.js';
import { endLeftover, runCommand } from './runWorker.js';

const RUN_LIMIT_MS = 60 * 60_000;
const FOLLOW_WAIT_MS = 25_000;
// With a tail and install errors of control characters, an answer stays under 256 KB.
const SLICE_BYTES = 96 * 1024;
const MAX_INSTALL_ERRORS = 5;
const MAX_ERROR_CHARS = 1_500;
const RESTARTED =
  'DROIDEX restarted before the run finished. Run the command again if you still need it.';
const OVER_LIMIT = 'The run was ended because it reached the time limit of one hour.';

export interface RunHost {
  readonly handlers: RunHandlers;
  /** Ends every run of a PC that was removed. Refuse its calls first. */
  endRunsOf(callerId: string): Promise<void>;
  /** For when no PC is linked any more: ends every run, then deletes the project copies. */
  deleteCopies(): Promise<void>;
  close(): Promise<void>;
}

type Queued = z.infer<typeof RUN_CALLS.start.input> & { key: string };

const clip = (text: string) => text.slice(-MAX_ERROR_CHARS);

/** The asked PC: takes in projects and runs one command at a time, in order, each at most once. */
export function createRunHost(
  { copiesDir, runsDir }: { copiesDir: string; runsDir: string },
  runLimitMs = RUN_LIMIT_MS,
): RunHost {
  const folders = new RunFolders(runsDir);
  const inOrder = keyedQueue();
  const queue: Queued[] = [];
  const changes = new EventEmitter().setMaxListeners(0);
  const closing = new AbortController();
  let active: { key: string; abort: AbortController; done: Promise<void> } | undefined;

  const stateOf = (key: string): RunState => ({ status: folders.get(key)?.status ?? 'not found' });

  /** Ends the commands that a crash of DROIDEX left running, since they use the project copies. */
  const recover = async () => {
    for (const [key, { process }] of folders.open()) {
      if (process)
        await endLeftover(process).catch((error: unknown) => {
          console.error('A command left by a crash could not be ended:', errMsg(error));
        });
      const result = { ...NO_RESULT, error: RESTARTED };
      await folders.keep(key, { status: 'failed', savedAt: Date.now(), result });
    }
  };
  /** No call is answered before this, so nothing starts next to a command of the last time. */
  const recovered = recover();

  const carryOut = async (run: Queued, abort: AbortController) => {
    const startedAt = Date.now();
    const limit = setTimeout(() => {
      abort.abort('limit');
    }, runLimitMs);
    let status: HostRun['status'] = 'finished';
    let result: RunResult;
    try {
      // Saved before the command starts, so a restart never starts it again.
      await folders.save(run.key, { status: 'running', savedAt: Date.now() });
      changes.emit(run.key);
      const { copyDir, installErrors } = await inOrder(run.projectId, () =>
        applyProjectSnapshot({
          copiesDir,
          projectId: run.projectId,
          commit: run.commit,
          bundlePath: run.bundleBytes > 0 ? folders.file(run.key, 'bundle') : undefined,
          signal: abort.signal,
        }),
      );
      const cwd = join(copyDir, run.subpath);
      if (!existsSync(cwd))
        throw new RunError(`There is no folder "${run.subpath}" in this project.`);
      const done = await runCommand({
        cwd,
        command: run.command,
        outputFile: folders.file(run.key, 'output.log'),
        signal: abort.signal,
        onStart: (pid) => {
          const process = { pid, startedAt: Date.now() };
          void folders.keep(run.key, { status: 'running', savedAt: Date.now(), process });
        },
      });
      const failedInstalls = installErrors
        .slice(0, MAX_INSTALL_ERRORS)
        .map(({ dir, error }) => ({ dir, error: clip(error) }));
      result = { ...done, installErrors: failedInstalls };
    } catch (error) {
      status = 'failed';
      result = { ...NO_RESULT, error: clip(errMsg(error)) };
    } finally {
      clearTimeout(limit);
    }
    if (abort.signal.aborted) {
      const { reason } = abort.signal as { reason: 'stop' | 'limit' | 'quit' };
      status = reason === 'stop' ? 'stopped' : 'failed';
      result.error = { stop: undefined, limit: OVER_LIMIT, quit: RESTARTED }[reason];
    }
    result.durationMs ||= Date.now() - startedAt;
    await rm(folders.file(run.key, 'bundle'), { force: true }).catch(() => undefined);
    await folders.keep(run.key, { status, savedAt: Date.now(), result });
    changes.emit(run.key);
    active = undefined;
    startNext();
  };

  const startNext = () => {
    if (active || closing.signal.aborted) return;
    const run = queue.shift();
    if (!run) return;
    const abort = new AbortController();
    active = { key: run.key, abort, done: carryOut(run, abort) };
  };

  const stop = (key: string, mayControl: boolean): Promise<RunState> =>
    inOrder(key, async () => {
      const { status } = stateOf(key);
      if (active?.key === key) {
        active.abort.abort('stop');
        await active.done;
      } else if (status === 'not found' || status === 'queued') {
        // Off the queue before the first wait, in which the active run may end.
        const place = queue.findIndex((run) => run.key === key);
        if (place >= 0) queue.splice(place, 1);
        // Saved also for a run that is unknown here, if its start may still be on the way.
        if (status === 'queued' || mayControl) {
          const savedAt = Date.now();
          await folders.save(key, { status: 'stopped', savedAt, result: NO_RESULT });
          changes.emit(key);
        }
        await rm(folders.file(key, 'bundle'), { force: true });
      }
      return status === 'not found' ? { status } : stateOf(key);
    });

  const endRuns = async (keyStart: string) => {
    await recovered;
    // After a start that is still being saved.
    const open = await inOrder('start', () => Promise.resolve(folders.open()));
    const own = open.filter(([key]) => key.startsWith(keyStart));
    await Promise.all(own.map(([key]) => stop(key, false)));
  };

  const handler =
    <I extends { runId: string }, A>(
      call: RunCall<I, A>,
      answer: (key: string, input: I, signal: AbortSignal, mayControl: boolean) => Promise<A>,
    ): RunHandler =>
    async (raw, signal, callerId, mayControl) => {
      const input = parseRunCall(call.input, raw);
      await recovered;
      return answer(runKey(callerId, input.runId), input, signal, mayControl);
    };

  return {
    handlers: {
      'run.probe': handler(RUN_CALLS.probe, async (_key, { projectId }) => ({
        lastRun: await lastRunIn(join(copiesDir, projectId)),
      })),
      'run.chunk': handler(RUN_CALLS.chunk, (key, { offset, data }) =>
        inOrder(key, async () => {
          const bytes = Buffer.from(data, 'base64');
          const received = offset + bytes.length;
          if (folders.get(key)) return { received };
          const path = folders.file(key, 'bundle');
          const size = offset === 0 ? 0 : await fileSize(path);
          if (offset !== size) return { received: size };
          await mkdir(dirname(path), { recursive: true });
          await (offset === 0 ? writeFile : appendFile)(path, bytes);
          return { received };
        }),
      ),
      'run.start': handler(RUN_CALLS.start, (key, input) =>
        inOrder('start', () =>
          inOrder(key, async () => {
            if (!folders.get(key)) {
              const sent = await fileSize(folders.file(key, 'bundle'));
              if (input.bundleBytes > 0 && sent !== input.bundleBytes) return stateOf(key);
              await folders.save(key, { status: 'queued', savedAt: Date.now() });
              queue.push({ ...input, key });
              startNext();
              folders.prune().catch((error: unknown) => {
                console.error('Old runs could not be deleted:', errMsg(error));
              });
            }
            return stateOf(key);
          }),
        ),
      ),
      'run.follow': handler(RUN_CALLS.follow, async (key, { offset, status: seen }, signal) => {
        const run = folders.get(key);
        if (run && !isOver(run) && run.status === seen)
          await once(changes, key, {
            signal: AbortSignal.any([signal, closing.signal, AbortSignal.timeout(FOLLOW_WAIT_MS)]),
          }).catch(() => undefined);
        const result = folders.get(key)?.result;
        const output = folders.file(key, 'output.log');
        const part = await readPart(output, offset, SLICE_BYTES);
        const isEnd = offset + part.length >= (await fileSize(output));
        return {
          ...stateOf(key),
          data: part.toString('base64'),
          ...(isEnd && result && { result }),
        };
      }),
      'run.stop': handler(RUN_CALLS.stop, (key, _input, _signal, mayControl) =>
        stop(key, mayControl),
      ),
    },
    endRunsOf: (callerId) => endRuns(runKey(callerId, '')),
    async deleteCopies() {
      await endRuns('');
      const projectIds = await listProjectCopies(copiesDir);
      await Promise.all(
        projectIds.map((id) =>
          inOrder(id, () => rm(join(copiesDir, id), { recursive: true, force: true })),
        ),
      );
      // Stays when something else is in it.
      await rmdir(copiesDir).catch(() => undefined);
    },
    async close() {
      closing.abort();
      active?.abort.abort('quit');
      await active?.done;
    },
  };
}
