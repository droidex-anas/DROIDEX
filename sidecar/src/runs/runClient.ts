import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { appendFile, mkdir, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { errMsg } from '../errors.js';
import {
  buildStartResult,
  callWithRetry,
  dispatchRunToHost,
  isNonRetryableRunError,
  makeTrackedRun,
  readTail,
  resolveLinkedPc,
  type PersistedRun,
  type RemoteRunReport,
  type RpcTarget,
  type RunRequest,
  type SavedPc,
  type TrackedRun,
} from './runClientHelpers.js';
import {
  MAX_FOLLOW_WAIT_MS,
  RUN_METHODS,
  canonicalDir,
  isTerminalStatus,
  readJson,
  waitOrAbort,
  writeJsonAtomic,
  type LinkedPc,
  type LinkedPcs,
  type RunFollowResponse,
} from './runLink.js';
import { createSnapshot } from './snapshot.js';

export type { RemoteRunReport, RunRequest } from './runClientHelpers.js';

export interface RemoteRunsOptions {
  pcs: LinkedPcs;
  dataDir: string;
  waitMs?: number;
  retryBaseMs?: number;
  onResult?: (report: RemoteRunReport) => void;
}

/** Asking-PC run manager: packs and uploads snapshots, follows runs, persists across restarts, and stops with turns. */
export class RemoteRuns {
  private readonly outputsDir: string;
  private readonly activePath: string;
  private readonly prefsPath: string;
  private readonly waitMs: number;
  private readonly rpc: RpcTarget;
  private readonly prefs: Map<string, SavedPc>;
  private readonly active = new Map<string, TrackedRun>();
  private closed = false;

  constructor(private readonly options: RemoteRunsOptions) {
    this.outputsDir = join(options.dataDir, 'outputs');
    this.activePath = join(options.dataDir, 'active-runs.json');
    this.prefsPath = join(options.dataDir, 'project-run-pcs.json');
    this.waitMs = options.waitMs ?? 45_000;
    this.rpc = { pcs: options.pcs, retryBaseMs: options.retryBaseMs ?? 500 };
    mkdirSync(this.outputsDir, { recursive: true });
    this.prefs = new Map(Object.entries(readJson<Record<string, SavedPc>>(this.prefsPath, {})));
  }

  hasPcs(): boolean {
    return this.options.pcs.hasPcs();
  }

  preferredPc(folder: string): SavedPc | undefined {
    for (let dir = canonicalDir(folder); ; ) {
      const saved = this.prefs.get(dir);
      if (saved) return saved;
      const parent = dirname(dir);
      if (parent === dir) return undefined;
      dir = parent;
    }
  }

  private saveActive(): void {
    const kept = [...this.active.values()]
      .filter((r) => r.startedOnHost && !r.stoppedByUser)
      .map((r) => r.spec);
    writeJsonAtomic(this.activePath, kept);
  }

  async listPcs(): Promise<{ pcs: LinkedPc[]; note?: string }> {
    const pcs = await this.options.pcs.list();
    return pcs.length
      ? { pcs }
      : {
          pcs,
          note: 'No linked PC is set up yet. Link another PC in DROIDEX first, then try again.',
        };
  }

  private finishRun(
    run: TrackedRun,
    done: Omit<RemoteRunReport, 'runId' | 'appSessionId' | 'pcName' | 'command' | 'outputFile'>,
  ): RemoteRunReport {
    const { runId, appSessionId, pcName, command, outputFile } = run.spec;
    this.active.delete(runId);
    this.saveActive();
    const report: RemoteRunReport = { runId, appSessionId, pcName, command, outputFile, ...done };
    run.report = report;
    if (run.detached && !run.stoppedByUser) this.options.onResult?.(report);
    return report;
  }

  private async completeFollow(run: TrackedRun, res: RunFollowResponse): Promise<RemoteRunReport> {
    const { runId, pcId, outputFile, startedAt } = run.spec;
    await mkdir(dirname(outputFile), { recursive: true });
    await appendFile(outputFile, '');
    await callWithRetry(
      this.rpc,
      pcId,
      RUN_METHODS.ack,
      { runId },
      {
        signal: AbortSignal.timeout(10_000),
        retries: 2,
      },
    ).catch(() => undefined);
    return this.finishRun(run, {
      status: res.status as 'finished' | 'failed' | 'stopped',
      exitCode: res.exitCode ?? null,
      durationMs: res.durationMs ?? Date.now() - startedAt,
      tail: await readTail(outputFile),
      outputTruncated: res.outputTruncated ?? false,
      ...(res.hint && { hint: res.hint }),
      ...(res.installErrors && { installErrors: res.installErrors }),
      ...(res.error && { error: res.error }),
    });
  }

  private followLoop(run: TrackedRun, initialOffset: number): Promise<RemoteRunReport | undefined> {
    return (async () => {
      const { runId, pcId, outputFile, startedAt } = run.spec;
      let offset = initialOffset;
      let backoff = this.rpc.retryBaseMs;
      const alive = () => !this.closed && !run.stoppedByUser && !run.controller.signal.aborted;
      try {
        while (alive()) {
          let res: RunFollowResponse;
          try {
            res = (await this.options.pcs.call(
              pcId,
              RUN_METHODS.follow,
              { runId, offset, waitMs: MAX_FOLLOW_WAIT_MS, lastPosition: run.position },
              run.controller.signal,
            )) as RunFollowResponse;
            backoff = this.rpc.retryBaseMs;
          } catch (err) {
            if (!alive()) return undefined;
            if (isNonRetryableRunError(err)) {
              return this.finishRun(run, {
                status: 'failed',
                exitCode: null,
                durationMs: Date.now() - startedAt,
                tail: await readTail(outputFile),
                outputTruncated: false,
                error: errMsg(err),
              });
            }
            await waitOrAbort(backoff, run.controller.signal);
            backoff = Math.min(backoff * 2, 5_000);
            continue;
          }
          if (res.data) {
            await mkdir(dirname(outputFile), { recursive: true });
            await appendFile(outputFile, Buffer.from(res.data, 'base64'));
          }
          offset = res.nextOffset;
          run.status = res.status;
          run.position = res.position;
          if (isTerminalStatus(res.status) && !res.hasMore)
            return await this.completeFollow(run, res);
        }
        return undefined;
      } finally {
        if (!this.closed && this.active.delete(runId)) this.saveActive();
      }
    })();
  }

  async start(
    appSessionId: string,
    input: RunRequest,
    defaultFolder?: string,
    toolSignal?: AbortSignal,
  ) {
    const folder = (input.folder?.trim() ? input.folder : defaultFolder)?.trim();
    if (!folder) throw new Error('Choose a project folder first, or pass folder to run_on.');
    if (!existsSync(folder)) throw new Error(`Folder "${folder}" does not exist on this PC.`);
    const pc = resolveLinkedPc(await this.options.pcs.list(), input.pc, this.preferredPc(folder));
    const snapshot = await createSnapshot(folder);
    const alwaysSaved = input.always === true;
    if (alwaysSaved) {
      this.prefs.set(canonicalDir(snapshot.repoRoot), { pcId: pc.id, pcName: pc.name });
      writeJsonAtomic(this.prefsPath, Object.fromEntries(this.prefs));
    }
    const runId = randomUUID();
    const run = makeTrackedRun({
      runId,
      appSessionId,
      pcId: pc.id,
      pcName: pc.name,
      command: input.command,
      folder,
      outputFile: join(this.outputsDir, `${runId}.log`),
      startedAt: Date.now(),
    });
    this.active.set(runId, run);
    const onToolAbort = () => {
      void this.stopRun(run);
    };
    toolSignal?.addEventListener('abort', onToolAbort, { once: true });
    try {
      const remoteWarning = await dispatchRunToHost(this.rpc, run, folder, snapshot);
      this.saveActive();
      run.done = this.followLoop(run, 0);
      await Promise.race([run.done, waitOrAbort(this.waitMs, run.controller.signal)]);
      toolSignal?.removeEventListener('abort', onToolAbort);
      return buildStartResult(run, remoteWarning, alwaysSaved);
    } catch (err) {
      toolSignal?.removeEventListener('abort', onToolAbort);
      if (run.startedOnHost && (run.stoppedByUser || run.controller.signal.aborted))
        await this.stopRun(run);
      else this.active.delete(runId);
      throw err;
    }
  }

  private async stopRun(run: TrackedRun): Promise<void> {
    run.stoppedByUser = true;
    run.controller.abort();
    if (this.active.delete(run.spec.runId)) this.saveActive();
    if (run.startedOnHost && !run.stopSent) {
      run.stopSent = true;
      await callWithRetry(
        this.rpc,
        run.spec.pcId,
        RUN_METHODS.stop,
        { runId: run.spec.runId },
        { signal: AbortSignal.timeout(6_000), retries: 1 },
      ).catch(() => undefined);
    }
  }

  async stopForSession(appSessionId: string): Promise<void> {
    const owned = [...this.active.values()].filter((r) => r.spec.appSessionId === appSessionId);
    await Promise.all(owned.map((r) => this.stopRun(r)));
  }

  resumePending(): void {
    for (const spec of readJson<PersistedRun[]>(this.activePath, [])) {
      if (this.active.has(spec.runId)) continue;
      const run = makeTrackedRun(spec, true);
      this.active.set(spec.runId, run);
      run.done = stat(spec.outputFile)
        .then(
          (s) => s.size,
          () => 0,
        )
        .then((offset) => this.followLoop(run, offset));
    }
  }

  /** Local shutdown only: keeps remote runs running and persisted for the next launch. */
  close(): void {
    this.closed = true;
    for (const run of this.active.values()) run.controller.abort();
  }
}
