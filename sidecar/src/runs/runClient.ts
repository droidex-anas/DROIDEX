import { randomUUID } from 'node:crypto';
import { appendFile, mkdir, readdir, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { errMsg } from '../errors.js';
import { readJson } from '../jsonFiles.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';
import { RunError } from './git.js';
import {
  CHUNK_BYTES,
  DAY_MS,
  KEEP_MS,
  MAX_BUNDLE_BYTES,
  MAX_OUTPUT_BYTES,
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
import { createBundle, createSnapshot } from './snapshot.js';

const TOOL_WAIT_MS = 45_000;
const ANSWER_MS = 45_000;
const FIRST_PAUSE_MS = 500;
const MAX_PAUSE_MS = 30_000;

const savedRun = z.object({
  runId: z.string(),
  appSessionId: z.string(),
  pcId: z.string(),
  pcName: z.string(),
  command: z.string(),
  folder: z.string(),
  createdAt: z.number(),
  /** Names the private files that stayed on this PC. */
  notSent: z.string().optional(),
  notSentCount: z.number().optional(),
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
  /** How many those are, for the chat's row. */
  notSentCount?: number;
}

interface RemoteRunsOptions {
  pcs: LinkedPcs;
  dataDir: string;
  /** The chat's own folder. */
  folderOf: (appSessionId: string) => string | null;
  /** Takes a result no tool call waits for. Returns false when it could not be kept. */
  onResult: (appSessionId: string, report: RemoteRunReport) => boolean;
  /** How long the tool call waits. Tests make it short. */
  waitMs?: number;
}

/** One saved run and the worker that carries it out. */
interface Job {
  run: SavedRun;
  stopped: AbortController;
  /** Ends the work when the run is stopped or DROIDEX quits. */
  signal: AbortSignal;
  /** How far the project is on its way, such as "12 of 24 MB". None once the run is there. */
  sending?: string;
  /** The tool call that still waits for the result. */
  watcher?: (report: RemoteRunReport) => void;
}

type RunningJob = Pick<Job, 'run' | 'signal'>;

/**
 * The asking PC's runs. Each has one saved record and one worker, which goes on after a
 * lost line or a restart until the result is handed over.
 */
export class RemoteRuns {
  readonly pcs: LinkedPcs;
  readonly preferred: PreferredPcs;
  private readonly jobs = new Map<string, Job>();
  private readonly stoppedAt = new Map<string, number>();
  private readonly inOrder = keyedQueue();
  private readonly closing = new AbortController();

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
    if (request.always) await this.preferred.save(project, pc).catch(onThisPc);
    signal?.throwIfAborted();
    const run: SavedRun = {
      runId: randomUUID(),
      appSessionId,
      pcId: pc.id,
      pcName: pc.name,
      command: request.command,
      folder,
      createdAt: Date.now(),
      isStopped: false,
    };
    await this.save(run).catch(onThisPc);
    const job = this.launch(run, false);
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
    const now = job.sending
      ? `Still sending ${basename(project)} to ${pc.name}: ${job.sending}`
      : `Still running on ${pc.name}`;
    return {
      status: 'running' as const,
      runId: run.runId,
      pc: pc.name,
      ...saved,
      note: `${now}. Its result will wake this chat when it finishes. Do not wait or poll. To end it early, call run_stop.`,
    };
  }

  /** Ends one run that the chat started earlier. */
  async stopRun(appSessionId: string, runId: string) {
    const job = this.jobs.get(runId);
    if (job?.run.appSessionId !== appSessionId)
      throw new Error('This chat has no run with that id. It may have finished already.');
    await this.stop(job);
    return { status: 'stopped' as const, runId, pc: job.run.pcName };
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
        this.launch(savedRun.parse(readJson(join(this.recordsDir, name))), true);
      } catch (error) {
        console.error('A saved run could not be read:', errMsg(error));
      }
    }
  }

  /** DROIDEX quits here. The runs go on over there, and the next start goes on with them. */
  close(): void {
    this.closing.abort();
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

  private launch(run: SavedRun, isResumed: boolean): Job {
    const stopped = new AbortController();
    if (run.isStopped) stopped.abort();
    const job = { run, stopped, signal: AbortSignal.any([stopped.signal, this.closing.signal]) };
    this.jobs.set(run.runId, job);
    this.work(job, isResumed).catch((error: unknown) => {
      console.error('A finished run could not be cleaned up:', errMsg(error));
    });
    return job;
  }

  private async stop(job: Job): Promise<void> {
    const { run } = job;
    if (this.closing.signal.aborted || run.isStopped) return;
    run.isStopped = true;
    job.stopped.abort();
    await this.save(run).catch((error: unknown) => {
      console.error('The stop of a run could not be saved:', errMsg(error));
    });
    const report = this.report(run, 'stopped');
    if (job.watcher) job.watcher(report);
    else this.options.onResult(run.appSessionId, report);
  }

  /** Carries the run out, hands its result over and deletes its record. */
  private async work(job: Job, isResumed: boolean): Promise<void> {
    const { run } = job;
    const report = await this.carryOut(job, isResumed)
      .catch(onThisPc)
      .catch((error: unknown) => this.report(run, 'failed', { error: errMsg(error) }));
    const isDelivered = await this.repeat(job, () => {
      this.deliver(job, report);
    }).then(
      () => true,
      () => false,
    );
    const { signal } = this.closing;
    if (run.isStopped)
      await this.ask({ run, signal }, RUN_CALLS.stop, { runId: run.runId }).catch(() => undefined);
    // Otherwise the next start of DROIDEX goes on with the record.
    if (isDelivered || (run.isStopped && !signal.aborted)) await this.forget(run);
    await this.deleteOldOutputs();
  }

  private async carryOut(job: Job, isResumed: boolean): Promise<RemoteRunReport> {
    let isThere = isResumed && (await this.isThere(job));
    while (!isThere) isThere = await this.send(job);
    return this.follow(job);
  }

  /** Whether the other PC has the run. If not, it may be started there. */
  private async isThere(job: Job): Promise<boolean> {
    const { runId, createdAt, pcName } = job.run;
    const { status } = await this.ask(job, RUN_CALLS.follow, { runId, offset: 0 });
    // The other PC forgets old runs, so a late start could be the second.
    if (status === 'not found' && Date.now() - createdAt > DAY_MS)
      throw new RunError(`${pcName} doesn’t know this run, and it is too old to start now.`);
    return status !== 'not found';
  }

  /** Packs the project as it is now, sends it and starts the run. False when parts got lost there. */
  private async send(job: Job): Promise<boolean> {
    const { run } = job;
    const { runId, command } = run;
    job.sending = 'packing its files';
    const folder = await realpath(run.folder);
    const snapshot = await createSnapshot(folder);
    run.notSent = snapshot.notSent;
    run.notSentCount = snapshot.notSentCount;
    await this.save(run);
    const { projectId } = snapshot;
    const { lastRun } = await this.ask(job, RUN_CALLS.probe, { runId, projectId });
    const bundle = await createBundle({ ...snapshot, lastRun });
    try {
      if (bundle.bytes > MAX_BUNDLE_BYTES)
        throw new RunError(
          `This project is too large to send: ${inMb(bundle.bytes)} MB, and ${inMb(MAX_BUNDLE_BYTES)} MB is the limit.`,
        );
      const start = {
        runId,
        projectId,
        command,
        commit: bundle.commit,
        bundleBytes: bundle.bytes,
        subpath: relative(snapshot.repoRoot, folder).replaceAll('\\', '/'),
      };
      for (let offset = 0; bundle.needed && offset < bundle.bytes; ) {
        job.sending = `${inMb(offset)} of ${inMb(bundle.bytes)} MB`;
        const data = (await readPart(bundle.filePath, offset, CHUNK_BYTES)).toString('base64');
        offset = (await this.ask(job, RUN_CALLS.chunk, { runId, offset, data })).received;
      }
      let isRepeated = false;
      return await this.repeat(job, async () => {
        // The start may have arrived, with only its answer lost.
        if (isRepeated && (await this.isThere(job))) return true;
        isRepeated = true;
        return (await this.call(job, RUN_CALLS.start, start)).status !== 'not found';
      });
    } finally {
      job.sending = undefined;
      if (bundle.needed) await bundle.cleanup();
    }
  }

  /** Writes the output to its file here until the run is over. */
  private async follow(job: Job): Promise<RemoteRunReport> {
    const { run } = job;
    const path = this.outputFile(run);
    let seen: RunState['status'] | undefined;
    for (;;) {
      const { status, result } = await this.repeat(job, async () => {
        const sent = { runId: run.runId, offset: await fileSize(path), status: seen };
        const { data, ...answer } = await this.ask(job, RUN_CALLS.follow, sent);
        const output = Buffer.from(data, 'base64');
        if (sent.offset + output.length > MAX_OUTPUT_BYTES)
          throw new RunError(`${run.pcName} sent more output than it may.`);
        await mkdir(dirname(path), { recursive: true });
        await appendFile(path, output);
        return answer;
      });
      if (status === 'not found') throw new RunError(`${run.pcName} no longer knows this run.`);
      if (result && status !== 'queued' && status !== 'running')
        return this.report(run, status, {
          ...result,
          error: result.error && `${run.pcName}: ${result.error}`,
        });
      seen = status;
    }
  }

  private ask<I, A>(job: RunningJob, call: RunCall<I, A>, input: I): Promise<A> {
    return this.repeat(job, () => this.call(job, call, input));
  }

  private async call<I, A>({ run, signal }: RunningJob, call: RunCall<I, A>, input: I): Promise<A> {
    const sent = parseRunCall(call.input, input);
    const limited = AbortSignal.any([signal, AbortSignal.timeout(ANSWER_MS)]);
    const answer = await this.pcs
      .call(run.pcId, call.method, sent, limited)
      .catch((error: unknown) => {
        if (!(error instanceof RunError)) throw error;
        throw new RunError(`${run.pcName}: ${error.message}`);
      });
    return parseRunCall(call.answer, answer);
  }

  /** Does a step again until it works, the other PC says no or a day of trying is over. */
  private async repeat<T>({ run, signal }: RunningJob, step: () => T | Promise<T>): Promise<T> {
    let triedMs = 0;
    for (let pauseMs = FIRST_PAUSE_MS; ; pauseMs = Math.min(pauseMs * 2, MAX_PAUSE_MS)) {
      signal.throwIfAborted();
      const startedAt = Date.now();
      try {
        return await step();
      } catch (error) {
        if (error instanceof RunError) throw error;
        // No try takes longer than an answer may, so the rest is time this PC slept.
        triedMs += pauseMs + Math.min(Date.now() - startedAt, ANSWER_MS);
        if (triedMs > DAY_MS)
          throw new RunError(
            `Gave up on the run on ${run.pcName} after a day of trying: ${errMsg(error)}`,
          );
      }
      await delay(pauseMs, undefined, { signal });
    }
  }

  private deliver({ run, watcher }: Job, report: RemoteRunReport): void {
    if (watcher) watcher(report);
    else if (!this.options.onResult(run.appSessionId, report))
      throw new Error('The chat did not take the result yet.');
  }

  private report(run: SavedRun, status: Ended, result: Partial<RunResult> = {}): RemoteRunReport {
    const { runId, pcName: pc, command, notSent, notSentCount } = run;
    const own = {
      runId,
      pc,
      command,
      status,
      notSent,
      notSentCount,
      outputFile: this.outputFile(run),
    };
    return { ...own, ...NO_RESULT, durationMs: Date.now() - run.createdAt, ...result };
  }

  private async deleteOldOutputs(): Promise<void> {
    const dir = join(this.options.dataDir, 'outputs');
    for (const name of await namesIn(dir)) {
      const path = join(dir, name);
      const { mtimeMs } = await stat(path);
      if (Date.now() - mtimeMs > KEEP_MS) await rm(path, { force: true });
    }
  }
}

const inMb = (bytes: number) => String(Math.ceil(bytes / 1024 ** 2));

/** The system's own words, such as a full disk, don't say whose PC they are about. */
const onThisPc = (error: unknown): never => {
  throw error instanceof RunError ? error : new RunError(`This PC: ${errMsg(error)}`);
};

const namesIn = (dir: string): Promise<string[]> => readdir(dir).catch(() => []);
