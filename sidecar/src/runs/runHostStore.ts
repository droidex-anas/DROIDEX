import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { errMsg } from '../errors.js';
import { readJson } from '../jsonFiles.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';
import { DAY_MS, fileSize, hostRun, keyedQueue, type HostRun } from './runLink.js';

const MAX_KEPT_OUTPUT_BYTES = 200 * 1024 * 1024;

/** The run's folder name starts with the PC that asked, so no other PC finds the run. */
export const runKey = (callerId: string, runId: string): string =>
  `${createHash('sha256').update(callerId).digest('hex').slice(0, 16)}-${runId}`;

export const isOver = ({ status }: HostRun): boolean => status !== 'queued' && status !== 'running';

/** The asked PC's runs: one folder each, with the record, the output and the bundle sent for it. */
export class RunFolders {
  private readonly runs = new Map<string, HostRun>();
  private readonly inOrder = keyedQueue();

  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    for (const key of readdirSync(dir)) {
      try {
        this.runs.set(key, hostRun.parse(readJson(this.file(key, 'run.json'))));
      } catch {
        // A project that was only half sent. The asking PC sends it again.
        rmSync(join(dir, key), { recursive: true, force: true });
      }
    }
  }

  /** The runs that still wait or run. */
  open(): [string, HostRun][] {
    return [...this.runs].filter(([, run]) => !isOver(run));
  }

  get(key: string): HostRun | undefined {
    return this.runs.get(key);
  }

  file(key: string, name: 'run.json' | 'output.log' | 'bundle'): string {
    return join(this.dir, key, name);
  }

  save(key: string, run: HostRun): Promise<void> {
    return this.inOrder(key, async () => {
      await writeFileAtomically(this.file(key, 'run.json'), JSON.stringify(run));
      this.runs.set(key, run);
    });
  }

  /** Saves it, or on a full disk keeps it in memory, so the asking PC still gets the result. */
  async keep(key: string, run: HostRun): Promise<void> {
    await this.save(key, run).catch((error: unknown) => {
      console.error('The state of a run could not be saved:', errMsg(error));
      this.runs.set(key, run);
    });
  }

  /**
   * Deletes what is a day old, and the oldest outputs past 200 MB together. The
   * record stays for the whole day, because it keeps the run from starting twice.
   */
  async prune(): Promise<void> {
    const age = (key: string) => this.runs.get(key)?.savedAt ?? Infinity;
    let kept = 0;
    for (const key of (await readdir(this.dir)).sort((a, b) => age(b) - age(a))) {
      const run = this.runs.get(key);
      if (run && !isOver(run)) continue;
      const { mtimeMs } = await stat(join(this.dir, key));
      if (Date.now() - (run?.savedAt ?? mtimeMs) > DAY_MS) {
        this.runs.delete(key);
        await rm(join(this.dir, key), { recursive: true, force: true });
        continue;
      }
      const output = this.file(key, 'output.log');
      const size = await fileSize(output);
      kept += size;
      if (size === 0 || kept <= MAX_KEPT_OUTPUT_BYTES || !run?.result) continue;
      await rm(output, { force: true });
      await this.save(key, { ...run, result: { ...run.result, outputTruncated: true } });
    }
  }
}
