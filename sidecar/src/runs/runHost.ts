import { EventEmitter, once } from 'node:events';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { errMsg } from '../errors.js';
import { RunError, isNoSpaceError, noSpaceError } from './git.js';
import {
  applyProjectSnapshot,
  fetchProjectBase,
  listProjectCopies,
  type FetchProjectBaseResult,
} from './projectCopy.js';
import { RunFolders, isOver, runKey } from './runHostStore.js';
import {
  MAX_BUNDLE_BYTES,
  NO_RESULT,
  RUN_CALLS,
  RUN_METHODS,
  fileSize,
  keyedQueue,
  parseRunCall,
  readPart,
  type HostRun,
  type RunAnswer,
  type RunCall,
  type RunHandler,
  type RunHandlers,
  type RunInput,
  type RunResult,
  type RunState,
} from './runLink.js';
import { TAIL_BYTES, endLeftover, runCommand } from './runWorker.js';

const RUN_LIMIT_MS = 60 * 60_000;
const FETCH_LIMIT_MS = 2 * 60_000;
const PROBE_WAIT_MS = 20_000;
const FOLLOW_WAIT_MS = 25_000;
// With a tail and install errors of control characters, an answer stays under 256 KB.
const SLICE_BYTES = 96 * 1024;
const MAX_INSTALL_ERRORS = 5;
const MAX_ERROR_CHARS = 1_500;
const RESTARTED =
  'DROIDEX on that PC restarted before the run finished. Run the command again if you still need it.';
const OVER_LIMIT = 'That PC ended the run because it reached the time limit of one hour.';

export interface RunHost {
  readonly handlers: RunHandlers;
  /** Ends every run of a PC that was removed or may no longer run commands here. Refuse its calls first. */
  endRunsOf(callerId: string): Promise<void>;
  /** For when no PC is linked any more: ends every run, then deletes the project copies. */
  deleteCopies(): Promise<void>;
  close(): Promise<void>;
}

type Queued = RunInput<'start'> & { key: string };
type Answers = {
  [C in RunCall]: (key: string, input: RunInput<C>, signal: AbortSignal) => Promise<RunAnswer<C>>;
};

const clip = (text: string) => text.slice(-MAX_ERROR_CHARS);

/** The asked PC: takes in projects and runs one command at a time, in order, each at most once. */
export function createRunHost({
  copiesDir,
  runsDir,
  runLimitMs = RUN_LIMIT_MS,
}: {
  copiesDir: string;
  runsDir: string;
  /** Tests make it short. */
  runLimitMs?: number;
}): RunHost {
  const folders = new RunFolders(runsDir);
  const inOrder = keyedQueue();
  const queue: Queued[] = [];
  /** The project copies being brought up to date, for runs that have not started. */
  const bases = new Map<string, Promise<FetchProjectBaseResult>>();
  const changes = new EventEmitter().setMaxListeners(0);
  const closing = new AbortController();
  let active: { key: string; abort: AbortController; done: Promise<void> } | undefined;

  const stateOf = (key: string): RunState => ({
    status: folders.get(key)?.status ?? 'not found',
    position: queue.findIndex((run) => run.key === key) + 1,
  });

  const tidy = () => {
    folders.prune().catch((error: unknown) => {
      console.error('Old runs could not be deleted:', errMsg(error));
    });
  };

  /** Ends the commands that a crash of DROIDEX left running, since they use the project copies. */
  const recover = async () => {
    for (const [key, { process }] of folders.open()) {
      if (process)
        await endLeftover(process).catch((error: unknown) => {
          console.error('A command left by a crash could not be ended:', errMsg(error));
        });
      const output = folders.file(key, 'output.log');
      const from = Math.max(0, (await fileSize(output)) - TAIL_BYTES);
      const tail = (await readPart(output, from, TAIL_BYTES)).toString('utf8');
      const result = { ...NO_RESULT, tail, error: RESTARTED };
      await folders.end(key, { status: 'failed', savedAt: Date.now(), result });
    }
    tidy();
  };
  /** No call is answered before this, so nothing starts next to a command of the last time. */
  const recovered = recover();

  /** Brings the project copy up to date from GitHub, for at most two minutes. */
  const fetchBase = async (project: RunInput<'probe'>) => {
    const tooLong = AbortSignal.timeout(FETCH_LIMIT_MS);
    const signal = AbortSignal.any([closing.signal, tooLong]);
    try {
      return await fetchProjectBase({ copiesDir, ...project, signal });
    } catch (error) {
      if (!tooLong.aborted) throw error;
      return await fetchProjectBase({ copiesDir, ...project, originUrl: undefined });
    }
  };

  const runOnce = async (run: Queued, abort: AbortController): Promise<HostRun> => {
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
        throw new RunError('INVALID_INPUT', `There is no folder "${run.subpath}" in this project.`);
      const done = await runCommand({
        cwd,
        command: run.command,
        outputFile: folders.file(run.key, 'output.log'),
        skippedEnv: run.skippedEnv,
        signal: abort.signal,
        onStart: (pid) => {
          const process = { pid, startedAt: Date.now() };
          folders
            .save(run.key, { status: 'running', savedAt: Date.now(), process })
            .catch((error: unknown) => {
              console.error('A running command could not be noted:', errMsg(error));
            });
        },
      });
      const failedInstalls = installErrors
        .slice(0, MAX_INSTALL_ERRORS)
        .map(({ dir, error }) => ({ dir, error: clip(error) }));
      result = { ...done, installErrors: failedInstalls };
    } catch (error) {
      status = 'failed';
      result = {
        ...NO_RESULT,
        error: clip(errMsg(isNoSpaceError(error) ? noSpaceError() : error)),
      };
    } finally {
      clearTimeout(limit);
    }
    if (abort.signal.aborted) {
      const { reason } = abort.signal as { reason: 'stop' | 'limit' | 'quit' };
      status = reason === 'stop' ? 'stopped' : 'failed';
      result.error = { stop: undefined, limit: OVER_LIMIT, quit: RESTARTED }[reason];
    }
    result.durationMs ||= Date.now() - startedAt;
    return { status, savedAt: Date.now(), result };
  };

  const carryOut = async (run: Queued, abort: AbortController) => {
    const ended = await runOnce(run, abort);
    await rm(folders.file(run.key, 'bundle'), { force: true }).catch(() => undefined);
    await folders.end(run.key, ended);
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
    for (const { key } of queue) changes.emit(key);
  };

  const stop = (key: string): Promise<RunState> =>
    inOrder(key, async () => {
      const before = stateOf(key);
      const isWaiting = before.status === 'not found' || before.status === 'queued';
      if (active?.key === key) {
        active.abort.abort('stop');
        await active.done;
      } else if (isWaiting) {
        // Saved also for a run that is unknown here: its start may still be on the way.
        await folders.save(key, {
          status: 'stopped',
          savedAt: Date.now(),
          result: NO_RESULT,
        });
        bases.delete(key);
        if (before.position > 0) queue.splice(before.position - 1, 1);
        for (const waiting of [key, ...queue.map((run) => run.key)]) changes.emit(waiting);
        await rm(folders.file(key, 'bundle'), { force: true });
      }
      return before.status === 'not found' ? before : stateOf(key);
    });

  const endRuns = async (keyStart: string) => {
    await recovered;
    // A run that is still being sent has only its base here. Its stop refuses a late start.
    const keys = new Set([...folders.open().map(([key]) => key), ...bases.keys()]);
    await Promise.all([...keys].filter((key) => key.startsWith(keyStart)).map(stop));
  };

  const answers: Answers = {
    async probe(key, input) {
      const base = bases.get(key) ?? inOrder(input.projectId, () => fetchBase(input));
      bases.set(key, base);
      base.catch(() => bases.delete(key));
      const ready = await Promise.race([base, delay(PROBE_WAIT_MS, undefined, { ref: false })]);
      return ready ? { have: ready.have, lastRun: ready.lastRun } : {};
    },

    chunk: (key, { offset, data }) =>
      inOrder(key, async () => {
        const bytes = Buffer.from(data, 'base64');
        const received = offset + bytes.length;
        if (folders.get(key)) return { received };
        if (received > MAX_BUNDLE_BYTES)
          throw new RunError('INVALID_INPUT', 'The project is too large to send.');
        const path = folders.file(key, 'bundle');
        const size = offset === 0 ? 0 : await fileSize(path);
        if (offset !== size) return { received: size };
        await mkdir(dirname(path), { recursive: true });
        await (offset === 0 ? writeFile : appendFile)(path, bytes);
        return { received };
      }),

    start: (key, input) =>
      inOrder(key, async () => {
        if (!folders.get(key)) {
          const sent = await fileSize(folders.file(key, 'bundle'));
          if (input.bundleBytes > 0 && sent !== input.bundleBytes) return stateOf(key);
          await folders.save(key, { status: 'queued', savedAt: Date.now() });
          bases.delete(key);
          queue.push({ ...input, key });
          startNext();
          tidy();
        }
        return stateOf(key);
      }),

    async follow(key, { offset, ...seen }, signal) {
      const isSame = () => {
        const { status, position } = stateOf(key);
        return status === seen.status && position === seen.position;
      };
      const run = folders.get(key);
      if (run && !isOver(run) && isSame())
        await once(changes, key, {
          signal: AbortSignal.any([signal, closing.signal, AbortSignal.timeout(FOLLOW_WAIT_MS)]),
        }).catch(() => undefined);
      const state = stateOf(key);
      const result = folders.get(key)?.result;
      const output = folders.file(key, 'output.log');
      const part = await readPart(output, offset, SLICE_BYTES);
      const isEnd = offset + part.length >= (await fileSize(output));
      return { ...state, data: part.toString('base64'), ...(isEnd && result && { result }) };
    },

    stop,
  };

  const handler =
    <C extends RunCall>(call: C, answer: Answers[C]): RunHandler =>
    async (raw, signal, callerId) => {
      const input = parseRunCall(RUN_CALLS[call].input, raw);
      await recovered;
      try {
        return await answer(runKey(callerId, input.runId), input, signal);
      } catch (error) {
        throw isNoSpaceError(error) ? noSpaceError() : error;
      }
    };

  return {
    handlers: {
      [RUN_METHODS.probe]: handler('probe', answers.probe),
      [RUN_METHODS.chunk]: handler('chunk', answers.chunk),
      [RUN_METHODS.start]: handler('start', answers.start),
      [RUN_METHODS.follow]: handler('follow', answers.follow),
      [RUN_METHODS.stop]: handler('stop', answers.stop),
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
