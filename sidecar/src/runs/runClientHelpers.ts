import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { relative } from 'node:path';
import { errMsg } from '../errors.js';
import { RunError } from './git.js';
import {
  MAX_CHUNK_BYTES,
  RUN_METHODS,
  canonicalDir,
  waitOrAbort,
  type LinkedPc,
  type LinkedPcs,
  type RunMethod,
  type RemoteRunStatus,
} from './runLink.js';
import { createBundle, type createSnapshot } from './snapshot.js';

export interface RunRequest {
  command: string;
  pc?: string;
  folder?: string;
  always?: boolean;
}
export interface RemoteRunReport {
  runId: string;
  appSessionId: string;
  pcName: string;
  command: string;
  status: 'finished' | 'failed' | 'stopped';
  exitCode: number | null;
  durationMs: number;
  tail: string;
  outputFile: string;
  outputTruncated: boolean;
  hint?: string;
  installErrors?: { dir: string; error: string }[];
  error?: string;
}
export interface SavedPc {
  pcId: string;
  pcName: string;
}
export interface PersistedRun {
  runId: string;
  appSessionId: string;
  pcId: string;
  pcName: string;
  command: string;
  folder: string;
  outputFile: string;
  startedAt: number;
}
export interface TrackedRun {
  spec: PersistedRun;
  controller: AbortController;
  startedOnHost: boolean;
  stoppedByUser: boolean;
  stopSent: boolean;
  detached: boolean;
  position: number;
  status: RemoteRunStatus;
  report?: RemoteRunReport;
  done: Promise<RemoteRunReport | undefined>;
}
export interface RpcTarget {
  pcs: LinkedPcs;
  retryBaseMs: number;
}

const TAIL_BYTES = 8 * 1024;

export const isNonRetryableRunError = (err: unknown): boolean =>
  err instanceof RunError ||
  Boolean(
    err &&
    typeof err === 'object' &&
    'code' in err &&
    (err.code === 'INVALID_INPUT' || err.code === 'NO_SPACE'),
  ) ||
  /Run not found on this PC|Run id already exists with different parameters/i.test(errMsg(err));

export async function readTail(filePath: string): Promise<string> {
  let fh;
  try {
    fh = await open(filePath, 'r');
    const { size } = await fh.stat();
    if (size === 0) return '';
    const buf = Buffer.allocUnsafe(Math.min(size, TAIL_BYTES));
    const { bytesRead } = await fh.read(buf, 0, buf.length, size - buf.length);
    let start = 0;
    while (start < bytesRead && (buf[start] & 0xc0) === 0x80) start += 1;
    return buf.subarray(start, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    await fh?.close().catch(() => undefined);
  }
}

export function resolveLinkedPc(
  pcs: LinkedPc[],
  requestedPc: string | undefined,
  saved: SavedPc | undefined,
): LinkedPc {
  if (!pcs.length)
    throw new Error(
      'No linked PC is set up yet. Link another PC in DROIDEX first, then try again.',
    );
  const names = pcs.map((p) => p.name).join(', ');
  let match: LinkedPc | undefined;
  if (requestedPc?.trim()) {
    const q = requestedPc.trim().toLowerCase();
    match = pcs.find((p) => p.id === requestedPc.trim() || p.name.toLowerCase() === q);
    if (!match)
      throw new Error(
        `No linked PC is named "${requestedPc.trim()}". Available PCs: ${names}. Pass one of those names or call pc_list.`,
      );
  } else if (saved) {
    match = pcs.find(
      (p) => p.id === saved.pcId || p.name.toLowerCase() === saved.pcName.toLowerCase(),
    );
    if (!match)
      throw new Error(
        `This project's saved PC ("${saved.pcName}") is no longer linked. Available PCs: ${names}. Pass pc with one of those names, or set always: true to update the default.`,
      );
  } else if (pcs.length === 1) {
    match = pcs[0];
  } else {
    throw new Error(
      `More than one PC is linked (${names}). Pass pc with the name you want to use, or set always: true to make one the default for this project.`,
    );
  }
  if (!match.online)
    throw new Error(
      `${match.name} is offline right now. Turn it on or reconnect DROIDEX there, or run the command on this PC instead.`,
    );
  return match;
}

export async function callWithRetry<T>(
  rpc: RpcTarget,
  pcId: string,
  method: RunMethod,
  input: unknown,
  opts: { signal: AbortSignal; retries?: number },
): Promise<T> {
  const retries = opts.retries ?? 6;
  const aborted = () => opts.signal.aborted;
  for (let attempt = 0; ; attempt += 1) {
    if (aborted()) throw new Error('The run was stopped.');
    try {
      return (await rpc.pcs.call(pcId, method, input, opts.signal)) as T;
    } catch (err) {
      if (aborted() || isNonRetryableRunError(err) || attempt >= retries) throw err;
      await waitOrAbort(Math.min(rpc.retryBaseMs * (attempt + 1), 5_000), opts.signal);
    }
  }
}

async function uploadBundleChunks(
  rpc: RpcTarget,
  pcId: string,
  filePath: string,
  totalBytes: number,
  signal: AbortSignal,
): Promise<string> {
  const uploadId = randomUUID();
  const fh = await open(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(Math.min(MAX_CHUNK_BYTES, totalBytes));
    for (let offset = 0; offset < totalBytes; ) {
      const { bytesRead } = await fh.read(
        buf,
        0,
        Math.min(buf.length, totalBytes - offset),
        offset,
      );
      if (bytesRead <= 0) break;
      const data = buf.subarray(0, bytesRead).toString('base64');
      await callWithRetry(
        rpc,
        pcId,
        RUN_METHODS.chunk,
        { uploadId, offset, totalBytes, data },
        { signal },
      );
      offset += bytesRead;
    }
    return uploadId;
  } finally {
    await fh.close().catch(() => undefined);
  }
}

export async function dispatchRunToHost(
  rpc: RpcTarget,
  run: TrackedRun,
  folder: string,
  snapshot: Awaited<ReturnType<typeof createSnapshot>>,
): Promise<string | undefined> {
  const { runId, pcId, command } = run.spec;
  const relSub = relative(canonicalDir(snapshot.repoRoot), canonicalDir(folder)).replaceAll(
    '\\',
    '/',
  );
  const subpath = relSub && relSub !== '.' ? relSub : undefined;
  const probe = await callWithRetry<{ have: string[]; lastRun?: string; remoteWarning?: string }>(
    rpc,
    pcId,
    RUN_METHODS.probe,
    {
      projectId: snapshot.projectId,
      originUrl: snapshot.originUrl,
      upstreamRef: snapshot.upstreamRef,
      offer: snapshot.offer,
    },
    { signal: run.controller.signal },
  );
  const bundle = await createBundle({
    repoRoot: snapshot.repoRoot,
    commit: snapshot.commit,
    have: probe.have,
    lastRun: probe.lastRun,
  });
  let uploadId: string | undefined;
  try {
    if (bundle.needed)
      uploadId = await uploadBundleChunks(
        rpc,
        pcId,
        bundle.filePath,
        bundle.bytes,
        run.controller.signal,
      );
  } finally {
    if (bundle.needed) await bundle.cleanup();
  }
  if (run.controller.signal.aborted) throw new Error('The run was stopped.');
  run.startedOnHost = true;
  const started = await callWithRetry<{ status: RemoteRunStatus; position: number }>(
    rpc,
    pcId,
    RUN_METHODS.start,
    {
      runId,
      projectId: snapshot.projectId,
      commit: bundle.commit,
      command,
      uploadId,
      subpath,
      skippedEnv: snapshot.skippedEnv,
    },
    { signal: run.controller.signal },
  );
  run.status = started.status;
  run.position = started.position;
  return probe.remoteWarning;
}

export function makeTrackedRun(spec: PersistedRun, resumed = false): TrackedRun {
  return {
    spec,
    controller: new AbortController(),
    startedOnHost: resumed,
    stoppedByUser: false,
    stopSent: false,
    detached: resumed,
    position: 0,
    status: resumed ? 'running' : 'preparing',
    done: Promise.resolve(undefined),
  };
}

export function buildStartResult(run: TrackedRun, remoteWarning?: string, alwaysSaved?: boolean) {
  const extra = { ...(remoteWarning && { remoteWarning }), ...(alwaysSaved && { alwaysSaved }) };
  if (run.report) {
    const { appSessionId: _, pcName, ...rest } = run.report;
    void _;
    return { ...rest, pc: pcName, ...extra };
  }
  const { runId, pcName, command, outputFile } = run.spec;
  if (run.stoppedByUser || run.controller.signal.aborted)
    return { status: 'stopped' as const, runId, pc: pcName, command, outputFile };
  run.detached = true;
  const place = run.position > 0 ? ` (queued at position ${String(run.position)})` : '';
  return {
    status: 'running' as const,
    runId,
    pc: pcName,
    command,
    position: run.position,
    outputFile,
    ...extra,
    note: `Still running on ${pcName}${place}. Its result will wake this chat when it finishes. Do not wait or poll.`,
  };
}
