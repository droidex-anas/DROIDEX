import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { z } from 'zod';
import { HEX_HASH, RunError } from './git.js';

/** One linked PC as seen by the asking PC. */
export interface LinkedPc {
  id: string;
  name: string;
  kind: 'computer' | 'worker';
  online: boolean;
  /** As the PC just told it. Absent when it is off or does not let this one control it. */
  load?: PcLoad;
}

export interface PcLoad {
  /** A Mac does not count memory it could free up at once. */
  freeMemoryMb: number;
  totalMemoryMb: number;
  cpuCount: number;
  /** Over the last minute. Windows has none. */
  loadAverage?: number;
}

/** The link seam: list linked PCs and send one bounded call to a PC. */
export interface LinkedPcs {
  /** Without any, no chat carries the tools for them. */
  hasPcs(): boolean;
  list(): Promise<LinkedPc[]>;
  /**
   * Rejects with a `RunError` when the other PC said no or is no longer linked.
   * After any other error the call may have been carried out, and may be sent again.
   */
  call(pcId: string, method: RunMethod, input: unknown, signal?: AbortSignal): Promise<unknown>;
}

export const RUN_METHODS = {
  probe: 'run.probe',
  chunk: 'run.chunk',
  start: 'run.start',
  follow: 'run.follow',
  stop: 'run.stop',
} as const;

export type RunMethod = (typeof RUN_METHODS)[keyof typeof RUN_METHODS];
/** `callerId` is the PC whose key the link proved, never what a message claims. */
export type RunHandler = (
  input: unknown,
  signal: AbortSignal,
  callerId: string,
) => Promise<unknown>;
export type RunHandlers = Record<RunMethod, RunHandler>;

export const DAY_MS = 24 * 60 * 60_000;
export const MAX_COMMAND_CHARS = 8_192;
export const MAX_BUNDLE_BYTES = 200 * 1024 * 1024;
export const CHUNK_BYTES = 128 * 1024;

const hash = z.string().regex(HEX_HASH);
const runId = z.string().regex(/^[a-zA-Z0-9_-]{8,64}$/);
const offset = z.number().int().min(0);
const runStatus = z.enum(['not found', 'queued', 'running', 'finished', 'failed', 'stopped']);
/** Where a run is: `position` counts the place in the queue from 1, and is 0 outside it. */
const runState = z.object({ status: runStatus, position: z.number() });

const runResult = z.object({
  exitCode: z.number().nullable(),
  durationMs: z.number(),
  tail: z.string(),
  outputTruncated: z.boolean(),
  hint: z.string().optional(),
  installErrors: z.array(z.object({ dir: z.string(), error: z.string() })).optional(),
  error: z.string().optional(),
});

/** What the asked PC saves of a run. */
export const hostRun = z.object({
  status: runStatus.exclude(['not found']),
  savedAt: z.number(),
  /** The command's shell while it runs, so a crash of DROIDEX does not leave it behind. */
  process: z.object({ pid: z.number(), startedAt: z.number() }).optional(),
  result: runResult.optional(),
});

const calls = {
  probe: {
    input: z
      .object({
        runId,
        projectId: hash,
        originUrl: z.string().max(2048).optional(),
        upstreamRef: z.string().max(256).optional(),
        offer: z.array(hash).max(512),
      })
      .strict(),
    /** Without `have`, GitHub is still being fetched there. Ask again. */
    answer: z.object({ have: z.array(hash).optional(), lastRun: hash.optional() }),
  },
  chunk: {
    input: z
      .object({ runId, offset, data: z.string().max(Math.ceil(CHUNK_BYTES / 3) * 4) })
      .strict(),
    /** Where the next chunk starts, also after a restart lost the earlier ones. */
    answer: z.object({ received: offset }),
  },
  start: {
    input: z
      .object({
        runId,
        projectId: hash,
        commit: hash,
        command: z.string().max(MAX_COMMAND_CHARS),
        bundleBytes: offset.max(MAX_BUNDLE_BYTES),
        subpath: z.string().max(1024),
        skippedEnv: z.boolean(),
      })
      .strict(),
    /** `not found`: the bundle is not whole there. Send it again. */
    answer: runState,
  },
  follow: {
    /** With the state last seen, the answer waits until that changes. */
    input: z.object({ runId, offset }).merge(runState.partial()).strict(),
    /** `data` is base64. `result` comes with the last of it. */
    answer: runState.extend({ data: z.string(), result: runResult.optional() }),
  },
  stop: { input: z.object({ runId }).strict(), answer: runState },
};

export type RunState = z.infer<typeof runState>;
export type RunResult = z.infer<typeof runResult>;
export type HostRun = z.infer<typeof hostRun>;
export type RunCall = keyof typeof calls;
interface Shapes {
  input: { [C in RunCall]: z.infer<(typeof calls)[C]['input']> };
  answer: { [C in RunCall]: z.infer<(typeof calls)[C]['answer']> };
}
export type RunInput<C extends RunCall> = Shapes['input'][C];
export type RunAnswer<C extends RunCall> = Shapes['answer'][C];

/** What each call takes and answers. */
export const RUN_CALLS: {
  [C in RunCall]: { input: z.ZodType<RunInput<C>>; answer: z.ZodType<RunAnswer<C>> };
} = calls;

export function parseRunCall<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw new RunError(
    'INVALID_INPUT',
    'The two PCs did not understand each other. Update DROIDEX on both.',
  );
}

/** The result of a command that gave none itself. */
export const NO_RESULT: RunResult = {
  exitCode: null,
  durationMs: 0,
  tail: '',
  outputTruncated: false,
};

/** Runs the work for one key in order, and for different keys side by side. */
export function keyedQueue() {
  const tails = new Map<string, Promise<unknown>>();
  return <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const done = (tails.get(key) ?? Promise.resolve()).then(work);
    const tail = done
      .catch(() => undefined)
      .then(() => {
        if (tails.get(key) === tail) tails.delete(key);
      });
    tails.set(key, tail);
    return done;
  };
}

export const fileSize = (path: string): Promise<number> =>
  stat(path).then(
    ({ size }) => size,
    () => 0,
  );

export async function readPart(path: string, offset: number, maxBytes: number): Promise<Buffer> {
  const end = Math.min(await fileSize(path), offset + maxBytes) - 1;
  if (end < offset) return Buffer.alloc(0);
  return Buffer.concat(await createReadStream(path, { start: offset, end }).toArray());
}
