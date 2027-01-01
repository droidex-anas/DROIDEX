import { z } from 'zod';
import { signedListSchema } from '@droidex/protocol/wire';
import type { LinkAnswer, LinkCall, PcKind } from '@droidex/protocol/wire';
import type { RunHandlers, RunMethod } from '../runs/runLink.js';
import { sharedUserSchema, type LinkedUser } from './linkedUser.js';
import type { PcList } from './pcList.js';
import { thisPcLoad } from './thisPc.js';

/** What a call works with on the PC that answers it. */
interface Answering {
  list: PcList;
  /** They check their input themselves. */
  runs?: RunHandlers;
  /** Absent on a worker, which counts nobody. */
  user?: Pick<LinkedUser, 'sync'>;
  /** Aborted when DROIDEX stops here. */
  stopped: AbortSignal;
}

interface LinkCallEntry<I extends z.ZodTypeAny, O extends z.ZodTypeAny> {
  from: readonly PcKind[];
  needsControl: boolean;
  input: I;
  output: O;
  run: (pc: Answering, input: z.output<I>, callerId: string) => Promise<z.input<O>>;
}
const entry = <I extends z.ZodTypeAny, O extends z.ZodTypeAny>(v: LinkCallEntry<I, O>) => v;
const runEntry = (method: RunMethod, needsControl: boolean) =>
  entry({
    from: ['computer'],
    needsControl,
    input: z.unknown(),
    output: z.unknown(),
    run: ({ runs, stopped }, input, callerId) => {
      if (!runs) throw new Error('This PC can’t run commands yet. Update DROIDEX on it.');
      return runs[method](input, stopped, callerId);
    },
  });

export const LINK_CALLS = {
  /** Answers with how busy this PC is. */
  ping: entry({
    from: ['computer'],
    needsControl: true,
    input: z.null(),
    output: z.object({
      freeMemoryMb: z.number(),
      totalMemoryMb: z.number(),
      cpuCount: z.number(),
      loadAverage: z.number().optional(),
    }),
    run: () => Promise.resolve(thisPcLoad()),
  }),
  'list.sync': entry({
    from: ['computer'],
    needsControl: false,
    input: signedListSchema,
    output: z.null(),
    run: async ({ list }, input) => {
      await list.merge(input);
      return null;
    },
  }),
  /** Each side takes the later user ID and counting switch of the two. */
  'user.sync': entry({
    from: ['computer'],
    needsControl: false,
    input: sharedUserSchema,
    output: sharedUserSchema,
    run: ({ user }, input) => {
      if (!user) throw new Error('This PC has no user ID.');
      return user.sync(input);
    },
  }),
  'run.probe': runEntry('run.probe', true),
  'run.chunk': runEntry('run.chunk', true),
  'run.start': runEntry('run.start', true),
  // What was accepted finishes after control is turned off. Both reach only the caller's own runs.
  'run.follow': runEntry('run.follow', false),
  'run.stop': runEntry('run.stop', false),
};
export type LinkMethod = keyof typeof LINK_CALLS;
export type LinkInput<M extends LinkMethod> = z.input<(typeof LINK_CALLS)[M]['input']>;
export type LinkOutput<M extends LinkMethod> = z.output<(typeof LINK_CALLS)[M]['output']>;

const MAX_RUNNING = 64;
const MAX_RUNNING_PER_PC = 16;
const MAX_SYNC_PER_PC = 4;
const MAX_AGE_MS = 5 * 60_000;
const KEEP_ANSWER_MS = 10 * 60_000;

interface CallEntry {
  answer: Promise<LinkAnswer>;
  finishedAt: number | null;
}

export class CallDesk {
  readonly startId = crypto.randomUUID();
  private readonly calls = new Map<string, CallEntry>();
  private readonly counts = { call: new Map<string, number>(), sync: new Map<string, number>() };
  private running = 0;
  constructor(
    private readonly pc: Answering,
    private readonly ownName: string,
  ) {}

  answer(callerId: string, call: LinkCall): Promise<LinkAnswer> {
    const refuse = (error: string, mayRetry?: true): Promise<LinkAnswer> =>
      Promise.resolve({ type: 'answer', id: call.id, ok: false, error, mayRetry });
    const from = this.pc.list.get(callerId);
    if (!from)
      return refuse(`This PC is not on ${this.ownName}’s list. Join again with a new link.`);
    if (!Object.hasOwn(LINK_CALLS, call.method))
      return refuse(`${this.ownName} can’t do “${call.method}” for another PC.`);
    const method = call.method as LinkMethod;
    const wanted = LINK_CALLS[method];
    if (!wanted.from.includes(from.kind))
      return refuse(
        `${from.name} is a ${from.kind}, so ${this.ownName} does nothing it asks. To change that, remove it and join it again as a computer.`,
      );
    const before = Date.now() - KEEP_ANSWER_MS;
    for (const [k, { finishedAt }] of this.calls)
      if (finishedAt !== null && finishedAt < before) this.calls.delete(k);
    const key = `${callerId} ${call.id}`;
    const known = this.calls.get(key);
    if (known) return known.answer;
    if (wanted.needsControl && !this.pc.list.mayControl(callerId))
      return refuse(
        `${from.name} may not control ${this.ownName}. Turn “Can control this computer” on for it on ${this.ownName}.`,
      );
    if (call.startId !== this.startId || call.age > MAX_AGE_MS)
      return refuse(
        `The line to ${this.ownName} was lost, and it can’t tell whether it already did this. Check there before you ask again.`,
        true,
      );
    const busy = `${this.ownName} is busy. Try again in a moment.`;
    return this.start(key, callerId, call, method) ?? refuse(busy, true);
  }

  private start(key: string, callerId: string, call: LinkCall, method: LinkMethod) {
    const isSync = method === 'list.sync';
    const map = isSync ? this.counts.sync : this.counts.call;
    const n = map.get(callerId) ?? 0;
    if (isSync ? n >= MAX_SYNC_PER_PC : n >= MAX_RUNNING_PER_PC || this.running >= MAX_RUNNING)
      return null;
    const started = { answer: this.run(call, method, callerId), finishedAt: null as number | null };
    this.calls.set(key, started);
    map.set(callerId, n + 1);
    if (!isSync) this.running++;
    void started.answer.then(() => {
      if (!isSync) this.running--;
      const left = (map.get(callerId) ?? 1) - 1;
      if (left > 0) map.set(callerId, left);
      else map.delete(callerId);
      started.finishedAt = Date.now();
    });
    return started.answer;
  }

  private async run(call: LinkCall, method: LinkMethod, callerId: string): Promise<LinkAnswer> {
    try {
      const def = LINK_CALLS[method] as LinkCallEntry<z.ZodTypeAny, z.ZodTypeAny>;
      const value: unknown = await def.run(this.pc, def.input.parse(call.input), callerId);
      return { type: 'answer', id: call.id, ok: true, value };
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : `${this.ownName} could not do this.`;
      const error =
        cause instanceof z.ZodError
          ? `${this.ownName} did not understand this. Update DROIDEX on both PCs.`
          : msg.slice(0, 2000);
      return { type: 'answer', id: call.id, ok: false, error };
    }
  }
}
