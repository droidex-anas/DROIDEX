import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { z } from 'zod';
import { HEX_HASH, RunError } from './git.js';

export type PcKind = 'computer' | 'worker';

/** One linked PC as seen by the asking PC. */
export interface LinkedPc {
  id: string;
  name: string;
  kind: PcKind;
  online: boolean;
  freeMemoryMb?: number;
  cpuCount?: number;
}

/** The link seam: list linked PCs and send one bounded RPC call to a PC. */
export interface LinkedPcs {
  /** Without any, no chat carries the tools for them. */
  hasPcs(): boolean;
  list(): Promise<LinkedPc[]>;
  call(pcId: string, method: RunMethod, input: unknown, signal?: AbortSignal): Promise<unknown>;
}

export const RUN_METHODS = {
  probe: 'run.probe',
  chunk: 'run.chunk',
  start: 'run.start',
  follow: 'run.follow',
  stop: 'run.stop',
  ack: 'run.ack',
} as const;

export type RunMethod = (typeof RUN_METHODS)[keyof typeof RUN_METHODS];
/** `callerId` is the PC whose key the link proved, never what a message claims. */
export type RunHandler = (
  input: unknown,
  signal: AbortSignal,
  callerId: string,
) => Promise<unknown>;
export type RunHandlers = Record<RunMethod, RunHandler>;
export type RemoteRunStatus =
  | 'queued'
  | 'preparing'
  | 'running'
  | 'finished'
  | 'failed'
  | 'stopped';

export interface RunFollowResponse {
  runId: string;
  status: RemoteRunStatus;
  position: number;
  offset: number;
  nextOffset: number;
  data: string;
  hasMore: boolean;
  exitCode?: number | null;
  stopped?: boolean;
  durationMs?: number;
  outputTruncated?: boolean;
  hint?: string;
  installErrors?: { dir: string; error: string }[];
  error?: string;
}

export const MAX_COMMAND_CHARS = 8_192;
export const MAX_CHUNK_BYTES = 128 * 1024;
export const MAX_FOLLOW_WAIT_MS = 25_000;
export const MAX_BUNDLE_BYTES = 200 * 1024 * 1024;

export const isTerminalStatus = (s: RemoteRunStatus) =>
  s === 'finished' || s === 'failed' || s === 'stopped';

const safeId = z.string().regex(/^[a-zA-Z0-9_-]{8,64}$/);
const hash = z.string().regex(HEX_HASH);
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export const probeIn = z
  .object({
    projectId: hash,
    originUrl: z.string().max(2048).optional(),
    upstreamRef: z.string().max(256).optional(),
    offer: z.array(hash).max(512).optional(),
  })
  .strict();

export const chunkIn = z
  .object({
    uploadId: safeId,
    totalBytes: z.number().int().min(1),
    offset: z.number().int().min(0),
    data: z.string().min(1),
  })
  .strict();

export const startIn = z
  .object({
    runId: safeId,
    projectId: hash,
    commit: hash,
    command: z
      .string()
      .max(MAX_COMMAND_CHARS)
      .refine((s) => s.trim().length > 0, 'Invalid command.'),
    uploadId: safeId.optional(),
    subpath: z.string().max(1024).optional(),
    skippedEnv: z.boolean().optional(),
  })
  .strict();

export const followIn = z
  .object({
    runId: safeId,
    offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    waitMs: z.number().int().min(0).max(MAX_FOLLOW_WAIT_MS).optional(),
    lastPosition: z.number().int().min(0).max(10_000).optional(),
  })
  .strict();

export const runIdIn = z.object({ runId: safeId }).strict();

export function parseIn<T>(schema: z.ZodType<T>, raw: unknown): T {
  const res = schema.safeParse(raw);
  if (!res.success)
    throw new RunError('INVALID_INPUT', res.error.issues[0]?.message ?? 'Invalid input.');
  return res.data;
}

export function cleanSubpath(v: string | undefined): string | undefined {
  if (!v) return undefined;
  if (v.includes('\0') || /^([/\\]|[A-Za-z]:)/.test(v))
    throw new RunError('INVALID_INPUT', 'Invalid subpath.');
  const parts = v.split(/[\\/]+/).filter((p) => p !== '.');
  if (parts.some((p) => !p || p === '..')) throw new RunError('INVALID_INPUT', 'Invalid subpath.');
  return parts.length ? parts.join('/') : undefined;
}

export function decodeChunk(data: string): Buffer {
  const maxEncoded = Math.ceil((MAX_CHUNK_BYTES * 4) / 3) + 4;
  if (data.length > maxEncoded || data.length % 4 !== 0 || !BASE64_RE.test(data))
    throw new RunError('INVALID_INPUT', 'Invalid chunk data.');
  const buf = Buffer.from(data, 'base64');
  if (!buf.length || buf.length > MAX_CHUNK_BYTES)
    throw new RunError('INVALID_INPUT', 'Invalid chunk size.');
  return buf;
}

export function waitOrAbort(
  ms: number,
  signal: AbortSignal,
  register?: (wake: () => void) => () => void,
) {
  return new Promise<void>((res) => {
    if (signal.aborted) {
      res();
      return;
    }
    let cleanup: (() => void) | undefined;
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      cleanup?.();
      cleanup = undefined;
      res();
    };
    const timer = setTimeout(done, ms);
    timer.unref();
    signal.addEventListener('abort', done, { once: true });
    cleanup = register?.(done);
  });
}

export function readJson<T>(path: string, fallback: T): T {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function canonicalDir(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

export function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
}
