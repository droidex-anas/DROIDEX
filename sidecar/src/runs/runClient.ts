import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { appendFile, mkdir, open, readdir, rm, stat } from 'node:fs/promises';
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
  RUN_CALLS,
  RUN_METHODS,
  fileSize,
  keyedQueue,
  parseRunCall,
  type LinkedPc,
  type LinkedPcs,
  type RunAnswer,
  type RunCall,
  type RunInput,
  type RunResult,
} from './runLink.js';
import { PreferredPcs } from './preferredPcs.js';
import {
  createBundle,
  createSnapshot,
  type BundleResult,
  type ProjectSnapshot,
} from './snapshot.js';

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
  snapshot: z
    .object({
      projectId: z.string(),
      repoRoot: z.string(),
      commit: z.string(),
      offer: z.array(z.string()),
      skippedEnv: z.boolean(),
      originUrl: z.string().optional(),
      upstreamRef: z.string().optional(),
    })
    .optional(),
  /** The other PC has the run. */
  isStarted: z.boolean(),
  isStopped: z.boolean(),
});
type SavedRun = z.infer<typeof savedRun>;

export interface RunRequest {
  command: string;
  pc?: string;
  folder?: string;
  always?: boolean;
}

export interface RemoteRunReport extends RunResult {
  runId: string;
  pc: string;
  command: string;
  outputFile: string;
  status: 'finished' | 'failed' | 'stopped';
}

interface RemoteRunsOptions {
  pcs: LinkedPcs;
  dataDir: string;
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
  seen: { status?: RunAnswer<'follow'>['status']; position?: number };
  /** The tool call that still waits for the result. */
  watcher?: (report: RemoteRunReport) => void;
}

/**
 * The asking PC's runs. Each has one saved record and one worker, which goes on from
 * the record after a lost line or a restart until the result is handed over.
 */
export class RemoteRuns {
  readonly preferred: PreferredPcs;
  private readonly jobs = new Map<string, Job>();
  private readonly stoppedAt = new Map<string, number>();
  private readonly inOrder = keyedQueue();
  private closed = false;

  constructor(private readonly options: RemoteRunsOptions) {
    this.preferred = new PreferredPcs(options.pcs, join(options.dataDir, 'project-run-pcs.json'));
  }

  hasPcs(): boolean {
    return this.options.pcs.hasPcs();
  }

  async listPcs(): Promise<{ pcs: LinkedPc[]; note?: string }> {
    const pcs = await this.options.pcs.list();
    return pcs.length > 0 ? { pcs } : { pcs, note: 'No other PC is linked yet.' };
  }

  async start(
    appSessionId: string,
    request: RunRequest,
    chatFolder?: string,
    signal?: AbortSignal,
  ) {
    const calledAt = Date.now();
    const { folder, project, pc } = await this.preferred.target(request, chatFolder);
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
    let timer: ReturnType<typeof setTimeout> | undefined;
    const report = await new Promise<RemoteRunReport | undefined>((done) => {
      job.watcher = done;
      timer = setTimeout(() => {
        job.watcher = undefined;
        done(undefined);
      }, waitMs);
    });
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    const saved = request.always ? { savedAsDefault: true } : {};
    if (report) return { ...report, ...saved };
    const place = job.seen.position ? `, at place ${String(job.seen.position)} in its queue` : '';
    return {
      status: 'running' as const,
      runId: run.runId,
      pc: pc.name,
      ...saved,
      note: `Still running on ${pc.name}${place}. Its result will wake this chat when it finishes. Do not wait or poll.`,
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
      seen: {},
    };
    this.jobs.set(run.runId, job);
    this.carryOut(job).catch((error: unknown) => {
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
    job.watcher?.(this.unfinished(job.run, 'stopped'));
  }

  private async carryOut(job: Job): Promise<void> {
    try {
      await this.work(job);
    } finally {
      if (job.bundle?.needed) await job.bundle.cleanup();
    }
    await this.deleteOldOutputs();
  }

  /** Takes one repeatable step after another until the run's record is no longer needed. */
  private async work(job: Job): Promise<void> {
    const { run } = job;
    let pauseMs = FIRST_PAUSE_MS;
    for (;;) {
      if (this.closed) return;
      const { signal } = job.abort;
      const isStopping = run.isStopped;
      try {
        if (isStopping) {
          await this.ask(job, 'stop', { runId: run.runId });
          break;
        }
        const report = await this.step(job);
        if (report && this.deliver(job, report)) break;
        if (!report) {
          pauseMs = FIRST_PAUSE_MS;
          continue;
        }
      } catch (error) {
        const isSilent = Date.now() - job.lastAnswerAt > DAY_MS;
        if (isSilent || error instanceof RunError) {
          const reason = isSilent ? `${run.pcName} did not answer for a day.` : errMsg(error);
          if (isStopping || this.deliver(job, this.unfinished(run, 'failed', reason))) break;
        }
      }
      await delay(pauseMs, undefined, { signal }).catch(() => undefined);
      pauseMs = Math.min(pauseMs * 2, MAX_PAUSE_MS);
    }
    await this.forget(run);
  }

  /** Does the next thing this run needs. Every step may be repeated. */
  private async step(job: Job): Promise<RemoteRunReport | undefined> {
    const { run, bundle } = job;
    const { runId, snapshot } = run;
    if (run.isStarted) return this.follow(job);
    // The other PC forgets a run after a day, so a later start could be a second one.
    if (Date.now() - run.createdAt > DAY_MS)
      throw new RunError('INVALID_INPUT', `${run.pcName} did not answer for a day.`);
    if (job.mayHaveStarted) {
      const { status } = await this.ask(job, 'follow', { runId, offset: 0 });
      job.mayHaveStarted = false;
      if (status !== 'not found') await this.markStarted(run);
    } else if (!snapshot) {
      run.snapshot = await createSnapshot(run.folder);
      await this.save(run);
    } else if (!bundle) await this.pack(job, snapshot);
    else if (bundle.needed && job.sentBytes < bundle.bytes) await this.sendChunk(job, bundle);
    else {
      job.mayHaveStarted = true;
      const { status, position } = await this.ask(job, 'start', {
        runId,
        projectId: snapshot.projectId,
        commit: bundle.commit,
        command: run.command,
        bundleBytes: bundle.bytes,
        subpath: relative(snapshot.repoRoot, realpathSync(run.folder)).replaceAll('\\', '/'),
        skippedEnv: snapshot.skippedEnv,
      });
      job.mayHaveStarted = false;
      job.seen = { status, position };
      if (status === 'not found') job.sentBytes = 0;
      else await this.markStarted(run);
    }
    return undefined;
  }

  private markStarted(run: SavedRun): Promise<void> {
    run.isStarted = true;
    return this.save(run);
  }

  private async pack(job: Job, snapshot: ProjectSnapshot): Promise<void> {
    const { projectId, originUrl, upstreamRef, offer, repoRoot, commit } = snapshot;
    const { runId } = job.run;
    const project = { runId, projectId, originUrl, upstreamRef, offer };
    const { have, lastRun } = await this.ask(job, 'probe', project);
    if (!have) return;
    job.bundle = await createBundle({ repoRoot, commit, have, lastRun });
    if (job.bundle.bytes > MAX_BUNDLE_BYTES)
      throw new RunError('INVALID_INPUT', 'This project is too large to send: over 200 MB.');
  }

  private async sendChunk(job: Job, bundle: BundleResult & { needed: true }): Promise<void> {
    const offset = job.sentBytes;
    const bytes = Buffer.alloc(Math.min(CHUNK_BYTES, bundle.bytes - offset));
    const file = await open(bundle.filePath);
    try {
      await file.read(bytes, 0, bytes.length, offset);
    } finally {
      await file.close();
    }
    const data = bytes.toString('base64');
    const { received } = await this.ask(job, 'chunk', { runId: job.run.runId, offset, data });
    job.sentBytes = received;
  }

  private async follow(job: Job): Promise<RemoteRunReport | undefined> {
    const { run } = job;
    const path = this.outputFile(run);
    const offset = await fileSize(path);
    const { status, position, data, result } = await this.ask(job, 'follow', {
      runId: run.runId,
      offset,
      ...job.seen,
    });
    if (status === 'not found')
      throw new RunError('INVALID_INPUT', `${run.pcName} no longer knows this run.`);
    await mkdir(dirname(path), { recursive: true });
    await appendFile(path, Buffer.from(data, 'base64'));
    job.seen = { status, position };
    if (!result || status === 'queued' || status === 'running') return undefined;
    return this.report(run, status, result);
  }

  private async ask<C extends RunCall>(
    job: Job,
    call: C,
    input: RunInput<C>,
  ): Promise<RunAnswer<C>> {
    const signal = AbortSignal.any([job.abort.signal, AbortSignal.timeout(ANSWER_MS)]);
    const answer = await this.options.pcs.call(job.run.pcId, RUN_METHODS[call], input, signal);
    job.lastAnswerAt = Date.now();
    return parseRunCall(RUN_CALLS[call].answer, answer);
  }

  /** Hands the result over, unless a stop or a quit came first. False when it could not be kept. */
  private deliver({ run, watcher }: Job, report: RemoteRunReport): boolean {
    if (run.isStopped || this.closed) return false;
    if (!watcher) return this.options.onResult(run.appSessionId, report);
    watcher(report);
    return true;
  }

  private report(
    run: SavedRun,
    status: RemoteRunReport['status'],
    result: RunResult,
  ): RemoteRunReport {
    const { runId, pcName: pc, command } = run;
    return { runId, pc, command, status, outputFile: this.outputFile(run), ...result };
  }

  private unfinished(run: SavedRun, status: 'failed' | 'stopped', error?: string): RemoteRunReport {
    const durationMs = Date.now() - run.createdAt;
    return this.report(run, status, {
      exitCode: null,
      durationMs,
      tail: '',
      outputTruncated: false,
      error,
    });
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

const namesIn = (dir: string): Promise<string[]> => readdir(dir).catch(() => []);
