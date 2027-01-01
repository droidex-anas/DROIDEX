import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readdir, realpath, rm, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { errMsg } from '../errors.js';
import { readJson } from '../jsonFiles.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';
import { RunError } from './git.js';
import {
  CHUNK_BYTES,
  DAY_MS,
  MAX_BUNDLE_BYTES,
  NO_RESULT,
  RUN_CALLS,
  fileSize,
  keyedQueue,
  parseRunCall,
  readPart,
  type LinkedPcs,
  type RunCall,
  type RunResult,
  type RunState,
} from './runLink.js';
import { PreferredPcs } from './preferredPcs.js';
import type { runOnInput } from './runTools.js';
import { createBundle, createSnapshot, type BundleResult } from './snapshot.js';

const TOOL_WAIT_MS = 45_000;
const ANSWER_MS = 45_000;
const FIRST_PAUSE_MS = 500;
const MAX_PAUSE_MS = 30_000;
const KEEP_OUTPUT_MS = 7 * DAY_MS;

const savedRun = z.object({
  runId: z.string(),
  appSessionId: z.string(),
  pcId: z.string(),
  pcName: z.string(),
  command: z.string(),
  folder: z.string(),
  createdAt: z.number(),
  /** The project as it was. Unset until it is packed. */
  snapshot: RUN_CALLS.probe.input
    .omit({ runId: true })
    .extend({
      repoRoot: z.string(),
      commit: z.string(),
      notSent: z.string().optional(),
      /** The chat's folder in the project. */
      subpath: z.string(),
    })
    .optional(),
  /** The other PC has the run. */
  isStarted: z.boolean(),
  isStopped: z.boolean(),
});
type SavedRun = z.infer<typeof savedRun>;
type RunRequest = z.infer<typeof runOnInput>;

type Ended = 'finished' | 'failed' | 'stopped';

export interface RemoteRunReport extends RunResult {
  runId: string;
  pc: string;
  command: string;
  outputFile: string;
  status: Ended;
  /** The private files that stayed on this PC. */
  notSent?: string;
}

interface RemoteRunsOptions {
  pcs: LinkedPcs;
  dataDir: string;
  /** The chat's own folder. */
  folderOf: (appSessionId: string) => string | null;
  /** Takes a result no tool call waits for. Returns false when it could not be kept. */
  onResult: (appSessionId: string, report: RemoteRunReport) => boolean;
  /** Whether the chat was already given this result, just before DROIDEX ended. */
  hasResult: (appSessionId: string, runId: string) => boolean;
  /** How long the tool call waits. Tests make it short. */
  waitMs?: number;
}

/** One saved run and the worker that carries it out. */
interface Job {
  run: SavedRun;
  /** Ends what the worker does right now. */
  abort: AbortController;
  lastAnswerAt: number;
  bundle?: BundleResult;
  sentBytes: number;
  /** The start may have arrived: ask before sending it again. */
  mayHaveStarted: boolean;
  seen?: RunState['status'];
  /** The tool call that still waits for the result. */
  watcher?: (report: RemoteRunReport) => void;
}

/**
 * The asking PC's runs. Each has one saved record and one worker, which goes on from
 * the record after a lost line or a restart until the result is handed over.
 */
export class RemoteRuns {
  readonly pcs: LinkedPcs;
  readonly preferred: PreferredPcs;
  private readonly jobs = new Map<string, Job>();
  private readonly stoppedAt = new Map<string, number>();
  private readonly inOrder = keyedQueue();
  private closed = false;

  constructor(private readonly options: RemoteRunsOptions) {
    this.pcs = options.pcs;
    this.preferred = new PreferredPcs(options.pcs, join(options.dataDir, 'project-run-pcs.json'));
  }

  /** Where the chat's request really runs. */
  target(appSessionId: string, request: RunRequest) {
    return this.preferred.target(request, this.options.folderOf(appSessionId));
  }

  async start(appSessionId: string, request: RunRequest, signal?: AbortSignal) {
    const calledAt = Date.now();
    const { folder, project, pc } = await this.target(appSessionId, request);
    if (!pc.online) throw new Error(`${pc.name} is off or can’t be reached right now.`);
    if (request.always) await this.preferred.save(project, pc);
    signal?.throwIfAborted();
    const run: SavedRun = {
      runId: randomUUID(),
      appSessionId,
      pcId: pc.id,
      pcName: pc.name,
      command: request.command,
      folder,
      createdAt: Date.now(),
      isStarted: false,
      isStopped: false,
    };
    await this.save(run);
    const job = this.launch(run);
    const stop = () => void this.stop(job);
    signal?.addEventListener('abort', stop);
    // The chat may have been stopped while its PC was looked up.
    if (signal?.aborted || (this.stoppedAt.get(appSessionId) ?? 0) >= calledAt) stop();
    const waitMs = (this.options.waitMs ?? TOOL_WAIT_MS) - (Date.now() - calledAt);
    const report = await new Promise<RemoteRunReport | undefined>((done) => {
      const timer = setTimeout(() => {
        job.watcher = undefined;
        done(undefined);
      }, waitMs);
      job.watcher = (result) => {
        clearTimeout(timer);
        done(result);
      };
    });
    signal?.removeEventListener('abort', stop);
    const saved = request.always ? { savedAsDefault: true } : {};
    if (report) return { ...report, ...saved };
    return {
      status: 'running' as const,
      runId: run.runId,
      pc: pc.name,
      ...saved,
      note: `Still running on ${pc.name}. Its result will wake this chat when it finishes. Do not wait or poll.`,
    };
  }

  /** Ends the chat's runs. Each stop is saved, then sent until the other PC confirms it. */
  async stopForSession(appSessionId: string): Promise<void> {
    this.stoppedAt.set(appSessionId, Date.now());
    const own = [...this.jobs.values()].filter(({ run }) => run.appSessionId === appSessionId);
    await Promise.all(own.map((job) => this.stop(job)));
  }

  /** Goes on with the runs that the last start of DROIDEX left, before kept results are sent. */
  async resumePending(): Promise<void> {
    for (const name of await namesIn(this.recordsDir)) {
      const runId = name.replace(/\.json$/, '');
      if (runId === name || this.jobs.has(runId)) continue;
      try {
        const run = savedRun.parse(readJson(join(this.recordsDir, name)));
        if (this.options.hasResult(run.appSessionId, runId)) await this.forget(run);
        else this.launch(run);
      } catch (error) {
        console.error('A saved run could not be read:', errMsg(error));
      }
    }
  }

  /** DROIDEX quits here. The runs go on over there, and the next start goes on with them. */
  close(): void {
    this.closed = true;
    for (const { abort } of this.jobs.values()) abort.abort();
  }

  private get recordsDir(): string {
    return join(this.options.dataDir, 'runs');
  }

  private outputFile({ runId }: SavedRun): string {
    return join(this.options.dataDir, 'outputs', `${runId}.log`);
  }

  private save(run: SavedRun): Promise<void> {
    return this.inOrder(run.runId, () =>
      writeFileAtomically(join(this.recordsDir, `${run.runId}.json`), JSON.stringify(run)),
    );
  }

  private async forget({ runId }: SavedRun): Promise<void> {
    this.jobs.delete(runId);
    await this.inOrder(runId, () => rm(join(this.recordsDir, `${runId}.json`), { force: true }));
  }

  private launch(run: SavedRun): Job {
    const job: Job = {
      run,
      abort: new AbortController(),
      lastAnswerAt: Date.now(),
      sentBytes: 0,
      mayHaveStarted: run.snapshot !== undefined,
    };
    this.jobs.set(run.runId, job);
    this.work(job).catch((error: unknown) => {
      console.error('A finished run could not be cleaned up:', errMsg(error));
    });
    return job;
  }

  private async stop(job: Job): Promise<void> {
    if (this.closed || job.run.isStopped) return;
    job.run.isStopped = true;
    await this.save(job.run).catch((error: unknown) => {
      console.error('The stop of a run could not be saved:', errMsg(error));
    });
    const { abort } = job;
    job.abort = new AbortController();
    abort.abort();
    job.watcher?.(this.report(job.run, 'stopped'));
  }

  /** Takes one repeatable step after another until the run's record is no longer needed. */
  private async work(job: Job): Promise<void> {
    const { run } = job;
    let pauseMs = FIRST_PAUSE_MS;
    let isDone = false;
    while (!isDone && !this.closed) {
      const { signal } = job.abort;
      const isStopping = run.isStopped;
      try {
        isDone = await this.step(job);
        pauseMs = FIRST_PAUSE_MS;
      } catch (error) {
        const isSilent = Date.now() - job.lastAnswerAt > DAY_MS;
        if (isSilent || error instanceof RunError) {
          const reason = isSilent ? `${run.pcName} did not answer for a day.` : errMsg(error);
          isDone = isStopping || this.deliver(job, 'failed', { error: reason });
        }
        if (isDone) break;
        await delay(pauseMs, undefined, { signal }).catch(() => undefined);
        pauseMs = Math.min(pauseMs * 2, MAX_PAUSE_MS);
      }
    }
    if (job.bundle?.needed) await job.bundle.cleanup();
    if (isDone) await this.forget(run);
    await this.deleteOldOutputs();
  }

  /** Does the next thing this run needs, and may be repeated. True once nothing is left to do. */
  private async step(job: Job): Promise<boolean> {
    const { run, bundle } = job;
    const { runId, snapshot } = run;
    if (run.isStopped) {
      await this.ask(job, RUN_CALLS.stop, { runId });
      return true;
    }
    if (run.isStarted) return this.follow(job);
    // The other PC forgets a run after a day, so a later start could be a second one.
    if (Date.now() - run.createdAt > DAY_MS)
      throw new RunError('INVALID_INPUT', `${run.pcName} did not answer for a day.`);
    if (job.mayHaveStarted) {
      const { status } = await this.ask(job, RUN_CALLS.follow, { runId, offset: 0 });
      job.mayHaveStarted = false;
      run.isStarted = status !== 'not found';
    } else if (!snapshot) {
      const folder = await realpath(run.folder).catch(packingFailed(run.folder));
      const packed = await createSnapshot(folder).catch(packingFailed(run.folder));
      const subpath = relative(packed.repoRoot, folder).replaceAll('\\', '/');
      run.snapshot = { ...packed, subpath };
    } else if (!bundle) {
      const { repoRoot, commit } = snapshot;
      const { have, lastRun } = await this.ask(job, RUN_CALLS.probe, { runId, ...snapshot });
      if (!have) return false;
      job.bundle = await createBundle({ repoRoot, commit, have, lastRun }).catch(
        packingFailed(repoRoot),
      );
      if (job.bundle.bytes > MAX_BUNDLE_BYTES)
        throw new RunError('INVALID_INPUT', 'This project is too large to send: over 200 MB.');
    } else if (bundle.needed && job.sentBytes < bundle.bytes) {
      const offset = job.sentBytes;
      const data = (await readPart(bundle.filePath, offset, CHUNK_BYTES)).toString('base64');
      job.sentBytes = (await this.ask(job, RUN_CALLS.chunk, { runId, offset, data })).received;
    } else {
      job.mayHaveStarted = true;
      const { status } = await this.ask(job, RUN_CALLS.start, {
        runId,
        ...snapshot,
        commit: bundle.commit,
        command: run.command,
        bundleBytes: bundle.bytes,
      });
      job.mayHaveStarted = false;
      run.isStarted = status !== 'not found';
      if (!run.isStarted) job.sentBytes = 0;
    }
    if (run.isStarted || !snapshot) await this.save(run);
    return false;
  }

  private async follow(job: Job): Promise<boolean> {
    const { run } = job;
    const path = this.outputFile(run);
    const offset = await fileSize(path);
    const sent = { runId: run.runId, offset, status: job.seen };
    const { status, data, result } = await this.ask(job, RUN_CALLS.follow, sent);
    if (status === 'not found')
      throw new RunError('INVALID_INPUT', `${run.pcName} no longer knows this run.`);
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, Buffer.from(data, 'base64'));
    job.seen = status;
    if (!result || status === 'queued' || status === 'running') return false;
    if (this.deliver(job, status, result)) return true;
    throw new Error('The chat did not take the result yet.');
  }

  private async ask<I, A>(job: Job, call: RunCall<I, A>, input: I): Promise<A> {
    const signal = AbortSignal.any([job.abort.signal, AbortSignal.timeout(ANSWER_MS)]);
    const sent = parseRunCall(call.input, input);
    const answer = await this.pcs.call(job.run.pcId, call.method, sent, signal);
    job.lastAnswerAt = Date.now();
    return parseRunCall(call.answer, answer);
  }

  /** Hands the result over, unless a stop or a quit came first. False when it could not be kept. */
  private deliver({ run, watcher }: Job, status: Ended, result: Partial<RunResult>): boolean {
    if (run.isStopped || this.closed) return false;
    const report = this.report(run, status, result);
    if (!watcher) return this.options.onResult(run.appSessionId, report);
    watcher(report);
    return true;
  }

  private report(run: SavedRun, status: Ended, result: Partial<RunResult> = {}): RemoteRunReport {
    const { runId, pcName: pc, command, snapshot } = run;
    const notSent = snapshot?.notSent;
    const own = { runId, pc, command, status, notSent, outputFile: this.outputFile(run) };
    return { ...own, ...NO_RESULT, durationMs: Date.now() - run.createdAt, ...result };
  }

  private async deleteOldOutputs(): Promise<void> {
    const dir = join(this.options.dataDir, 'outputs');
    for (const name of await namesIn(dir)) {
      const path = join(dir, name);
      const { mtimeMs } = await stat(path);
      const isInUse = this.jobs.has(name.replace(/\.log$/, ''));
      if (!isInUse && Date.now() - mtimeMs > KEEP_OUTPUT_MS) await rm(path, { force: true });
    }
  }
}

/** Trying again does not help here, so this ends the run. */
const packingFailed = (folder: string) => (error: unknown) => {
  const reason = existsSync(folder) ? errMsg(error) : `The folder ${folder} no longer exists.`;
  throw new RunError('INVALID_INPUT', reason);
};

const namesIn = (dir: string): Promise<string[]> => readdir(dir).catch(() => []);
