import { EventEmitter, once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, open, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { errMsg } from '../errors.js';
import { RunError, isNoSpaceError, noSpaceError } from './git.js';
import {
  applyProjectSnapshot,
  fetchProjectBase,
  type FetchProjectBaseResult,
} from './projectCopy.js';
import { RESTARTED, RunFolders, endedEarly, isOver, runKey } from './runHostStore.js';
import {
  MAX_BUNDLE_BYTES,
  RUN_CALLS,
  RUN_METHODS,
  keyedQueue,
  fileSize,
  parseRunCall,
  type HostRun,
  type RunAnswer,
  type RunCall,
  type RunHandler,
  type RunHandlers,
  type RunInput,
  type RunResult,
  type RunState,
} from './runLink.js';
import { runCommand } from './runWorker.js';

const RUN_LIMIT_MS = 60 * 60_000;
const FETCH_LIMIT_MS = 2 * 60_000;
const PROBE_WAIT_MS = 20_000;
const FOLLOW_WAIT_MS = 25_000;
const HALF_SENT_MS = 60 * 60_000;
const MAX_INSTALL_ERRORS = 5;
const MAX_ERROR_CHARS = 1_500;
const OVER_LIMIT = 'That PC ended the run because it reached the time limit of one hour.';

interface RunHostOptions {
  copiesDir: string;
  runsDir: string;
  /** How long one run may take. Tests make it short. */
  runLimitMs?: number;
}

export interface RunHost {
  readonly handlers: RunHandlers;
  close(): Promise<void>;
}

interface Queued extends RunInput<'start'> {
  key: string;
}

type Answers = {
  [C in RunCall]: (key: string, input: RunInput<C>, signal: AbortSignal) => Promise<RunAnswer<C>>;
};

/** The asked PC: takes in projects and runs one command at a time, in order, each at most once. */
export function createRunHost(options: RunHostOptions): RunHost {
  const { copiesDir, runsDir, runLimitMs = RUN_LIMIT_MS } = options;
  const folders = new RunFolders(runsDir);
  const inOrder = keyedQueue();
  const queue: Queued[] = [];
  /** Runs that were asked about but have not started. */
  const arriving = new Map<string, { at: number; base?: Promise<FetchProjectBaseResult> }>();
  const changes = new EventEmitter().setMaxListeners(0);
  const closing = new AbortController();
  let active: { key: string; abort: AbortController; done: Promise<void> } | undefined;

  const stateOf = (key: string): RunState => ({
    status: folders.get(key)?.status ?? 'not found',
    position: queue.findIndex((run) => run.key === key) + 1,
  });

  const deleteOld = async () => {
    for (const [key, { at }] of arriving)
      if (Date.now() - at > HALF_SENT_MS) {
        arriving.delete(key);
        await folders.remove(key);
      }
    await folders.prune();
  };
  const tidy = () => {
    deleteOld().catch((error: unknown) => {
      console.error('Old runs could not be deleted:', errMsg(error));
    });
  };
  tidy();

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
      const { exitCode, durationMs, tail, outputTruncated, hint } = await runCommand({
        cwd,
        command: run.command,
        outputFile: folders.file(run.key, 'output.log'),
        skippedEnv: run.skippedEnv,
        signal: abort.signal,
      });
      result = {
        exitCode,
        durationMs,
        tail,
        outputTruncated,
        hint,
        installErrors: installErrors
          .slice(0, MAX_INSTALL_ERRORS)
          .map(({ dir, error }) => ({ dir, error: error.slice(-MAX_ERROR_CHARS) })),
      };
    } catch (error) {
      const reason = isNoSpaceError(error) ? noSpaceError().message : errMsg(error);
      status = 'failed';
      result = endedEarly(reason.slice(0, MAX_ERROR_CHARS));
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
    await folders.save(run.key, ended).catch((error: unknown) => {
      console.error('A run’s result could not be saved:', errMsg(error));
      folders.keepInMemory(run.key, ended);
    });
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

  const answers: Answers = {
    async probe(key, input) {
      const base = arriving.get(key)?.base ?? inOrder(input.projectId, () => fetchBase(input));
      arriving.set(key, { at: Date.now(), base });
      base.catch(() => arriving.delete(key));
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
        const size = await fileSize(path);
        if (offset > size) return { received: size };
        arriving.set(key, { ...arriving.get(key), at: Date.now() });
        await mkdir(dirname(path), { recursive: true });
        const file = await open(path, offset === 0 ? 'w' : 'r+');
        try {
          await file.write(bytes, 0, bytes.length, offset);
        } finally {
          await file.close();
        }
        return { received };
      }),

    start: (key, input) =>
      inOrder(key, async () => {
        if (!folders.get(key)) {
          const sent = await fileSize(folders.file(key, 'bundle'));
          if (input.bundleBytes > 0 && sent !== input.bundleBytes) return stateOf(key);
          await folders.save(key, { status: 'queued', savedAt: Date.now() });
          arriving.delete(key);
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
      const { data, isEnd } = await folders.readOutput(key, offset);
      return { ...state, data: data.toString('base64'), ...(isEnd && result && { result }) };
    },

    stop: (key) =>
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
            result: endedEarly('It was stopped before it began.'),
          });
          arriving.delete(key);
          if (before.position > 0) queue.splice(before.position - 1, 1);
          for (const waiting of [key, ...queue.map((run) => run.key)]) changes.emit(waiting);
          await rm(folders.file(key, 'bundle'), { force: true });
        }
        return before.status === 'not found' ? before : stateOf(key);
      }),
  };

  const handler =
    <C extends RunCall>(call: C, answer: Answers[C]): RunHandler =>
    async (raw, signal, callerId) => {
      const input = parseRunCall(RUN_CALLS[call].input, raw);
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
    async close() {
      closing.abort();
      active?.abort.abort('quit');
      await active?.done;
    },
  };
}
