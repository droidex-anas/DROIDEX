import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { readJson } from '../jsonFiles.js';
import { writeFileAtomically } from '../projects/atomicWrite.js';
import { DAY_MS, fileSize, hostRun, type HostRun, type RunResult } from './runLink.js';

const MAX_KEPT_OUTPUT_BYTES = 200 * 1024 * 1024;
// With a tail and install errors of control characters, an answer stays under 256 KB.
const SLICE_BYTES = 96 * 1024;

/** The run's folder name. It holds the PC that asked, so no other PC finds the run. */
export const runKey = (callerId: string, runId: string): string =>
  `${createHash('sha256').update(callerId).digest('hex').slice(0, 16)}-${runId}`;

export const isOver = ({ status }: HostRun): boolean => status !== 'queued' && status !== 'running';

/** The asked PC's runs: one folder each, with the record, the output and the bundle sent for it. */
export class RunFolders {
  private readonly runs = new Map<string, HostRun>();

  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    for (const key of readdirSync(dir)) {
      const run = this.load(key);
      if (run) this.runs.set(key, run);
      // A project that was only half sent. The asking PC sends it again.
      else rmSync(join(dir, key), { recursive: true, force: true });
    }
  }

  get(key: string): HostRun | undefined {
    return this.runs.get(key);
  }

  file(key: string, name: 'run.json' | 'output.log' | 'bundle'): string {
    return join(this.dir, key, name);
  }

  async save(key: string, run: HostRun): Promise<void> {
    await writeFileAtomically(this.file(key, 'run.json'), JSON.stringify(run));
    this.runs.set(key, run);
  }

  /** For a result that can't be saved, for example on a full disk. The asking PC still gets it. */
  keepInMemory(key: string, run: HostRun): void {
    this.runs.set(key, run);
  }

  remove(key: string): Promise<void> {
    this.runs.delete(key);
    return rm(join(this.dir, key), { recursive: true, force: true });
  }

  /**
   * Deletes runs that ended a day ago, and the oldest outputs past 200 MB together.
   * The record stays for the whole day, because it keeps the run from starting twice.
   */
  async prune(): Promise<void> {
    const over = [...this.runs]
      .filter(([, run]) => isOver(run))
      .sort(([, a], [, b]) => b.savedAt - a.savedAt);
    let kept = 0;
    for (const [key, run] of over) {
      if (Date.now() - run.savedAt > DAY_MS) {
        await this.remove(key);
        continue;
      }
      const size = await fileSize(this.file(key, 'output.log'));
      kept += size;
      if (size === 0 || kept <= MAX_KEPT_OUTPUT_BYTES) continue;
      await rm(this.file(key, 'output.log'), { force: true });
      if (run.result)
        await this.save(key, { ...run, result: { ...run.result, outputTruncated: true } });
    }
  }

  async readOutput(key: string, offset: number): Promise<{ data: Buffer; isEnd: boolean }> {
    const path = this.file(key, 'output.log');
    const size = await fileSize(path);
    if (offset >= size) return { data: Buffer.alloc(0), isEnd: true };
    const file = await open(path);
    try {
      const buffer = Buffer.alloc(Math.min(SLICE_BYTES, size - offset));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
      return { data: buffer.subarray(0, bytesRead), isEnd: offset + bytesRead >= size };
    } finally {
      await file.close();
    }
  }

  private load(key: string): HostRun | undefined {
    try {
      const run = hostRun.parse(readJson(this.file(key, 'run.json')));
      return isOver(run) ? run : { ...run, status: 'failed', result: endedEarly(RESTARTED) };
    } catch {
      return undefined;
    }
  }
}

export const RESTARTED =
  'DROIDEX on that PC restarted before the run finished. Run the command again if you still need it.';

export const endedEarly = (error: string): RunResult => ({
  exitCode: null,
  durationMs: 0,
  tail: '',
  outputTruncated: false,
  error,
});
