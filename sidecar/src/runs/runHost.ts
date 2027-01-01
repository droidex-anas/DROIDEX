import { mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { errMsg } from '../errors.js';
import { RunError, isNoSpaceError, noSpaceError } from './git.js';
import { applyProjectSnapshot, fetchProjectBase } from './projectCopy.js';
import {
  UploadStore,
  createKeyedLock,
  enforceOutputBudget,
  formatFollow,
  loadRunRecords,
  markStopped,
  readOutputSlice,
  resolveCopyCwd,
  saveRunRecords,
  type RunRecord,
} from './runHostStore.js';
import {
  MAX_BUNDLE_BYTES,
  MAX_CHUNK_BYTES,
  MAX_FOLLOW_WAIT_MS,
  RUN_METHODS,
  chunkIn,
  cleanSubpath,
  decodeChunk,
  followIn,
  isTerminalStatus,
  parseIn,
  probeIn,
  runIdIn,
  startIn,
  waitOrAbort,
  type RunFollowResponse,
  type RunHandlers,
} from './runLink.js';
import { runCommand } from './runWorker.js';

export interface RunHostOptions {
  copiesDir: string;
  runsDir: string;
  maxOutputsBytes?: number;
  maxUploadsBytes?: number;
  maxBundleBytes?: number;
  maxOutputBytesPerRun?: number;
  commandTimeoutMs?: number;
}
export interface RunHost {
  readonly handlers: RunHandlers;
  activeRunIds(): string[];
  close(): Promise<void>;
}

/** Asked-PC host: probes copies, receives bundle chunks, queues and runs commands serially. */
export function createRunHost(options: RunHostOptions): RunHost {
  const outputsDir = join(options.runsDir, 'outputs');
  const statePath = join(options.runsDir, 'runs-state.json');
  const maxOutputsBytes = options.maxOutputsBytes ?? 100 * 1024 * 1024;
  const maxBundleBytes = options.maxBundleBytes ?? MAX_BUNDLE_BYTES;
  mkdirSync(outputsDir, { recursive: true });

  const uploads = new UploadStore(
    join(options.runsDir, 'uploads'),
    options.maxUploadsBytes ?? 256 * 1024 * 1024,
  );
  const runs = loadRunRecords(statePath);
  const starting = new Map<
    string,
    { projectId: string; commit: string; command: string; op: Promise<unknown> }
  >();
  const pendingBundles = new Map<string, string>();
  const waiters = new Map<string, Set<() => void>>();
  const withProjectLock = createKeyedLock();
  const queue: string[] = [];
  let activeRunId: string | null = null;
  let activeAbort: AbortController | null = null;
  let activeDone: Promise<void> | null = null;
  let closed = false;

  const save = () => {
    saveRunRecords(statePath, runs);
  };
  const pos = (id: string) => queue.indexOf(id) + 1;
  const notify = (id: string) => {
    for (const wake of [...(waiters.get(id) ?? [])]) wake();
  };

  const executeRun = async (rec: RunRecord) => {
    const controller = (activeAbort = new AbortController());
    const bundlePath = pendingBundles.get(rec.runId);
    pendingBundles.delete(rec.runId);
    try {
      await enforceOutputBudget(runs.values(), maxOutputsBytes);
      rec.status = 'preparing';
      save();
      notify(rec.runId);
      const applied = await withProjectLock(rec.projectId, () =>
        applyProjectSnapshot({
          copiesDir: options.copiesDir,
          projectId: rec.projectId,
          commit: rec.commit,
          bundlePath,
          signal: controller.signal,
        }),
      );
      if (controller.signal.aborted) {
        markStopped(rec);
        return;
      }
      const cwd = resolveCopyCwd(applied.copyDir, rec.subpath);
      rec.status = 'running';
      rec.installErrors = applied.installErrors.length ? applied.installErrors : undefined;
      save();
      notify(rec.runId);
      const res = await runCommand({
        cwd,
        command: rec.command,
        outputFile: rec.outputFile,
        maxOutputBytes: options.maxOutputBytesPerRun,
        timeoutMs: options.commandTimeoutMs,
        skippedEnv: rec.skippedEnv,
        signal: controller.signal,
        onOutput: () => {
          notify(rec.runId);
        },
      });
      Object.assign(rec, { status: res.stopped ? 'stopped' : 'finished', ...res });
    } catch (err) {
      if (controller.signal.aborted) markStopped(rec);
      else
        Object.assign(rec, {
          status: 'failed',
          error: isNoSpaceError(err) ? noSpaceError().message : errMsg(err),
        });
    } finally {
      if (bundlePath) await rm(bundlePath, { force: true }).catch(() => undefined);
      rec.finishedAt ??= Date.now();
      save();
      await enforceOutputBudget(runs.values(), maxOutputsBytes);
      activeAbort = activeRunId = activeDone = null;
      notify(rec.runId);
      pump();
    }
  };

  const pump = () => {
    if (closed || activeRunId !== null) return;
    const nextId = queue.shift();
    if (!nextId) return;
    const rec = runs.get(nextId);
    if (!rec || isTerminalStatus(rec.status)) {
      pump();
      return;
    }
    activeRunId = nextId;
    for (const id of queue) notify(id);
    activeDone = executeRun(rec);
  };

  const handlers: RunHandlers = {
    [RUN_METHODS.probe]: async (raw, signal) => {
      const i = parseIn(probeIn, raw);
      const base = await withProjectLock(i.projectId, () =>
        fetchProjectBase({ copiesDir: options.copiesDir, ...i, signal }),
      );
      return {
        have: base.have,
        ...(base.lastRun && { lastRun: base.lastRun }),
        ...(base.remoteWarning && { remoteWarning: base.remoteWarning }),
      };
    },
    [RUN_METHODS.chunk]: async (raw) => {
      const i = parseIn(chunkIn, raw);
      if (i.totalBytes > maxBundleBytes)
        throw new RunError('INVALID_INPUT', 'Bundle exceeds size limit.');
      const chunk = decodeChunk(i.data);
      if (i.offset + chunk.length > i.totalBytes)
        throw new RunError('INVALID_INPUT', 'Chunk exceeds declared bundle size.');
      return uploads.putChunk(i.uploadId, i.offset, i.totalBytes, chunk);
    },
    [RUN_METHODS.start]: (raw) => {
      const i = parseIn(startIn, raw);
      const subpath = cleanSubpath(i.subpath);
      const same = (x: { projectId: string; commit: string; command: string }) =>
        x.projectId === i.projectId && x.commit === i.commit && x.command === i.command;
      const existing = runs.get(i.runId);
      if (existing) {
        if (!same(existing))
          return Promise.reject(
            new RunError('INVALID_INPUT', 'Run id already exists with different parameters.'),
          );
        return Promise.resolve({ runId: i.runId, status: existing.status, position: pos(i.runId) });
      }
      const inFlight = starting.get(i.runId);
      if (inFlight) {
        if (!same(inFlight))
          return Promise.reject(
            new RunError('INVALID_INPUT', 'Run id already exists with different parameters.'),
          );
        return inFlight.op;
      }
      const op = (async () => {
        if (i.uploadId !== undefined) pendingBundles.set(i.runId, await uploads.claim(i.uploadId));
        const rec: RunRecord = {
          runId: i.runId,
          projectId: i.projectId,
          commit: i.commit,
          command: i.command,
          subpath,
          skippedEnv: i.skippedEnv,
          status: 'queued',
          outputFile: join(outputsDir, `${i.runId}.log`),
        };
        runs.set(i.runId, rec);
        queue.push(i.runId);
        save();
        pump();
        return { runId: i.runId, status: rec.status, position: pos(i.runId) };
      })().finally(() => starting.delete(i.runId));
      starting.set(i.runId, { projectId: i.projectId, commit: i.commit, command: i.command, op });
      return op;
    },
    [RUN_METHODS.follow]: async (raw, signal): Promise<RunFollowResponse> => {
      const i = parseIn(followIn, raw);
      const rec = runs.get(i.runId);
      if (!rec) throw new RunError('INVALID_INPUT', 'Run not found on this PC.');
      const waitMs = i.waitMs ?? MAX_FOLLOW_WAIT_MS;
      let slice = await readOutputSlice(rec.outputFile, i.offset, MAX_CHUNK_BYTES);
      const unchanged = i.lastPosition === undefined || pos(i.runId) === i.lastPosition;
      if (
        !isTerminalStatus(rec.status) &&
        !slice.data.length &&
        unchanged &&
        waitMs > 0 &&
        !signal.aborted
      ) {
        await waitOrAbort(waitMs, signal, (wake) => {
          const set = waiters.get(i.runId) ?? new Set<() => void>();
          waiters.set(i.runId, set.add(wake));
          return () => set.delete(wake);
        });
        slice = await readOutputSlice(rec.outputFile, i.offset, MAX_CHUNK_BYTES);
      }
      return formatFollow(rec, pos(i.runId), i.offset, slice);
    },
    [RUN_METHODS.stop]: async (raw, signal) => {
      const { runId } = parseIn(runIdIn, raw);
      const inFlight = starting.get(runId);
      if (inFlight) await inFlight.op.catch(() => undefined);
      const rec = runs.get(runId);
      if (!rec) return { runId, status: 'unknown' as const };
      if (isTerminalStatus(rec.status)) return { runId, status: rec.status };
      const qIdx = queue.indexOf(runId);
      if (qIdx !== -1) {
        queue.splice(qIdx, 1);
        markStopped(rec);
        const bundle = pendingBundles.get(runId);
        pendingBundles.delete(runId);
        if (bundle) await rm(bundle, { force: true }).catch(() => undefined);
        save();
        notify(runId);
        for (const id of queue) notify(id);
        return { runId, status: rec.status };
      }
      if (activeRunId === runId && activeAbort) {
        activeAbort.abort();
        if (activeDone) await Promise.race([activeDone, waitOrAbort(5_000, signal)]);
      }
      return { runId, status: rec.status };
    },
    [RUN_METHODS.ack]: async (raw) => {
      const { runId } = parseIn(runIdIn, raw);
      const rec = runs.get(runId);
      if (rec && isTerminalStatus(rec.status)) {
        rec.fetched = true;
        await rm(rec.outputFile, { force: true }).catch(() => undefined);
        save();
      }
      return { ok: true as const };
    },
  };

  return {
    handlers,
    activeRunIds: () => [...(activeRunId ? [activeRunId] : []), ...queue],
    async close() {
      closed = true;
      for (const id of queue.splice(0)) {
        const rec = runs.get(id);
        if (rec) markStopped(rec);
        notify(id);
      }
      activeAbort?.abort();
      await activeDone;
      for (const set of waiters.values()) for (const wake of [...set]) wake();
      waiters.clear();
    },
  };
}
