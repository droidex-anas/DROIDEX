import { existsSync, mkdirSync } from 'node:fs';
import { appendFile, mkdir, open, readdir, rm, stat } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { RunError, isNoSpaceError, noSpaceError } from './git.js';
import {
  isTerminalStatus,
  readJson,
  writeJsonAtomic,
  type RemoteRunStatus,
  type RunFollowResponse,
} from './runLink.js';

export interface RunRecord {
  runId: string;
  projectId: string;
  commit: string;
  command: string;
  outputFile: string;
  status: RemoteRunStatus;
  subpath?: string;
  skippedEnv?: boolean;
  exitCode?: number | null;
  stopped?: boolean;
  durationMs?: number;
  outputTruncated?: boolean;
  hint?: string;
  installErrors?: { dir: string; error: string }[];
  error?: string;
  finishedAt?: number;
  fetched?: boolean;
}
interface UploadState {
  filePath: string;
  totalBytes: number;
  received: number;
  updatedAt: number;
  tail: Promise<void>;
}
const MAX_KEPT_RECORDS = 200;

export function resolveCopyCwd(copyDir: string, subpath?: string): string {
  const root = resolve(copyDir);
  const cwd = subpath ? resolve(root, subpath) : root;
  if ((cwd !== root && !cwd.startsWith(`${root}${sep}`)) || !existsSync(cwd))
    throw new RunError(
      'INVALID_INPUT',
      `Folder "${subpath ?? ''}" does not exist in this project copy.`,
    );
  return cwd;
}

export function markStopped(rec: RunRecord): void {
  Object.assign(rec, { status: 'stopped', stopped: true, finishedAt: Date.now() });
}

export function createKeyedLock() {
  const locks = new Map<string, Promise<void>>();
  return async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const prev = locks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const tail = prev.then(() => new Promise<void>((res) => (release = res)));
    locks.set(key, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(key) === tail) locks.delete(key);
    }
  };
}

export function formatFollow(
  rec: RunRecord,
  position: number,
  offset: number,
  slice: { data: string; nextOffset: number; hasMore: boolean },
): RunFollowResponse {
  const base: RunFollowResponse = {
    runId: rec.runId,
    status: rec.status,
    position,
    offset,
    ...slice,
  };
  if (!isTerminalStatus(rec.status)) return base;
  return {
    ...base,
    exitCode: rec.exitCode ?? null,
    stopped: rec.stopped ?? rec.status === 'stopped',
    durationMs: rec.durationMs ?? 0,
    outputTruncated: rec.outputTruncated ?? false,
    ...(rec.hint && { hint: rec.hint }),
    ...(rec.installErrors && { installErrors: rec.installErrors }),
    ...(rec.error && { error: rec.error }),
  };
}

export async function readOutputSlice(filePath: string, offset: number, maxBytes: number) {
  let fh;
  try {
    fh = await open(filePath, 'r');
    const { size } = await fh.stat();
    if (offset >= size) return { data: '', nextOffset: offset, hasMore: false };
    const buf = Buffer.allocUnsafe(Math.min(maxBytes, size - offset));
    const { bytesRead } = await fh.read(buf, 0, buf.length, offset);
    return {
      data: buf.subarray(0, bytesRead).toString('base64'),
      nextOffset: offset + bytesRead,
      hasMore: offset + bytesRead < size,
    };
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT')
      return { data: '', nextOffset: offset, hasMore: false };
    throw err;
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

export function loadRunRecords(statePath: string): Map<string, RunRecord> {
  const runs = new Map<string, RunRecord>();
  let dirty = false;
  for (const item of readJson<unknown[]>(statePath, [])) {
    if (!item || typeof item !== 'object' || typeof (item as RunRecord).runId !== 'string')
      continue;
    const rec = item as RunRecord;
    if (!isTerminalStatus(rec.status)) {
      Object.assign(rec, {
        status: 'failed',
        error: 'This PC restarted before the run finished. Run the command again.',
        finishedAt: Date.now(),
      });
      dirty = true;
    }
    runs.set(rec.runId, rec);
  }
  if (dirty) saveRunRecords(statePath, runs);
  return runs;
}

export function saveRunRecords(statePath: string, runs: Map<string, RunRecord>): void {
  if (runs.size > MAX_KEPT_RECORDS) {
    for (const old of [...runs.values()]
      .filter((r) => isTerminalStatus(r.status) && r.fetched)
      .sort((a, b) => (a.finishedAt ?? 0) - (b.finishedAt ?? 0))) {
      if (runs.size <= MAX_KEPT_RECORDS) break;
      runs.delete(old.runId);
    }
  }
  try {
    writeJsonAtomic(statePath, [...runs.values()]);
  } catch {
    /* best-effort persistence */
  }
}

export async function enforceOutputBudget(
  runs: Iterable<RunRecord>,
  maxBytes: number,
): Promise<void> {
  const items: { rec: RunRecord; size: number }[] = [];
  let total = 0;
  for (const rec of runs) {
    if (!isTerminalStatus(rec.status)) continue;
    const size = await stat(rec.outputFile).then(
      (s) => s.size,
      () => 0,
    );
    if (size > 0) {
      total += size;
      items.push({ rec, size });
    }
  }
  if (total <= maxBytes) return;
  items.sort(
    (a, b) =>
      Number(Boolean(b.rec.fetched)) - Number(Boolean(a.rec.fetched)) ||
      (a.rec.finishedAt ?? 0) - (b.rec.finishedAt ?? 0),
  );
  for (const item of items) {
    if (total <= maxBytes) break;
    await rm(item.rec.outputFile, { force: true }).catch(() => undefined);
    total -= item.size;
  }
}

/** Bounded store for half-sent Git bundle uploads on the asked PC. */
export class UploadStore {
  private readonly uploads = new Map<string, UploadState>();

  constructor(
    private readonly dir: string,
    private readonly maxBytes: number,
    private readonly maxConcurrent = 8,
    private readonly ttlMs = 15 * 60 * 1000,
  ) {
    mkdirSync(dir, { recursive: true });
    void readdir(dir)
      .then((files) => Promise.all(files.map((f) => rm(join(dir, f), { force: true }))))
      .catch(() => undefined);
  }

  async putChunk(id: string, offset: number, totalBytes: number, chunk: Buffer) {
    const now = Date.now();
    for (const [key, up] of [...this.uploads]) {
      if (now - up.updatedAt > this.ttlMs) {
        this.uploads.delete(key);
        await rm(up.filePath, { force: true }).catch(() => undefined);
      }
    }
    let target = this.uploads.get(id);
    if (!target) {
      const used = [...this.uploads.values()].reduce((sum, u) => sum + u.totalBytes, 0);
      if (this.uploads.size >= this.maxConcurrent || used + totalBytes > this.maxBytes)
        throw new RunError(
          'NO_SPACE',
          'This PC has too many unfinished project uploads right now. Wait a moment and try again.',
        );
      target = {
        filePath: join(this.dir, `${id}.bundle`),
        totalBytes,
        received: 0,
        updatedAt: now,
        tail: Promise.resolve(),
      };
      this.uploads.set(id, target);
    } else if (target.totalBytes !== totalBytes) {
      throw new RunError('INVALID_INPUT', 'Chunk totalBytes does not match upload.');
    }
    const op = target.tail.then(async () => {
      target.updatedAt = Date.now();
      if (offset + chunk.length <= target.received)
        return { received: target.received, complete: target.received === target.totalBytes };
      if (offset > target.received)
        throw new RunError('INVALID_INPUT', 'Chunk offset is ahead of received bytes.');
      const slice = offset < target.received ? chunk.subarray(target.received - offset) : chunk;
      await mkdir(this.dir, { recursive: true });
      await appendFile(target.filePath, slice).catch((err: unknown) => {
        throw isNoSpaceError(err) ? noSpaceError() : err;
      });
      target.received += slice.length;
      return { received: target.received, complete: target.received === target.totalBytes };
    });
    target.tail = op.then(
      () => undefined,
      () => undefined,
    );
    return op;
  }

  async claim(id: string): Promise<string> {
    const upload = this.uploads.get(id);
    if (!upload)
      throw new RunError('INVALID_INPUT', 'Project bundle upload was not found on this PC.');
    await upload.tail;
    if (upload.received !== upload.totalBytes)
      throw new RunError('INVALID_INPUT', 'Project bundle upload is incomplete.');
    this.uploads.delete(id);
    return upload.filePath;
  }
}
