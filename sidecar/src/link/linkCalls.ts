import { z } from 'zod';
import { pageSchema } from '@droidex/protocol/wire';
import type { LinkAnswer, LinkCall, PcKind } from '@droidex/protocol/wire';
import type { PcList } from './pcList.js';

interface CallContext {
  list: PcList;
  callerId: string;
  signal: AbortSignal;
  refresh: (callerId: string) => Promise<void>;
}
interface LinkCallEntry<I extends z.ZodTypeAny, O extends z.ZodTypeAny> {
  from: readonly PcKind[];
  ownOnly: boolean;
  needsControl: boolean;
  isList: boolean;
  input: I;
  output: O;
  run: (ctx: CallContext, input: z.output<I>) => Promise<z.input<O>>;
}
const entry = <I extends z.ZodTypeAny, O extends z.ZodTypeAny>(v: LinkCallEntry<I, O>) => v;

export const LINK_CALLS = {
  ping: entry({
    from: ['computer'],
    ownOnly: false,
    needsControl: true,
    isList: false,
    input: z.null(),
    output: z.object({ at: z.number() }),
    run: () => Promise.resolve({ at: Date.now() }),
  }),
  'list.page': entry({
    from: ['computer', 'worker'],
    ownOnly: true,
    needsControl: false,
    isList: true,
    input: z.null(),
    output: pageSchema,
    run: ({ list, callerId }) => Promise.resolve(list.pageFor(callerId)),
  }),
  'list.refresh': entry({
    from: ['computer'],
    ownOnly: true,
    needsControl: false,
    isList: true,
    input: z.null(),
    output: z.null(),
    run: async ({ callerId, refresh }) => {
      await refresh(callerId);
      return null;
    },
  }),
};
export type LinkMethod = keyof typeof LINK_CALLS;
export type LinkInput<M extends LinkMethod> = z.input<(typeof LINK_CALLS)[M]['input']>;
export type LinkOutput<M extends LinkMethod> = z.output<(typeof LINK_CALLS)[M]['output']>;

const MAX_RUNNING_PER_PC = 16;
const MAX_SYNC_PER_PC = 4;
const MAX_KEPT_PER_PC = 4096;
const MAX_AGE_MS = 5 * 60_000;
const KEEP_ANSWER_MS = 10 * 60_000;

interface CallEntry {
  answer: Promise<LinkAnswer>;
  startedAt: number;
  finishedAt: number | null;
}
interface PcCalls {
  calls: Map<string, CallEntry>;
  active: Set<AbortController>;
  evictedAt: number;
  running: number;
  syncing: number;
}

function trim(pc: PcCalls): void {
  for (const [id, item] of pc.calls) {
    if (pc.calls.size <= MAX_KEPT_PER_PC) break;
    if (item.finishedAt === null) continue;
    pc.calls.delete(id);
    if (item.startedAt > pc.evictedAt) pc.evictedAt = item.startedAt;
  }
}

export class CallDesk {
  readonly startId = crypto.randomUUID();
  private readonly pcs = new Map<string, PcCalls>();
  constructor(
    private readonly list: PcList,
    private readonly ownName: string,
    private readonly onRefresh: (callerId: string) => Promise<void> = () => Promise.resolve(),
  ) {}

  /** Aborts running commands for a dropped PC while keeping its running count and call ids. */
  stopPc(pcId: string): void {
    const pc = this.pcs.get(pcId);
    if (!pc) return;
    for (const controller of pc.active) controller.abort();
  }
  stopAll(): void {
    for (const pc of this.pcs.values()) for (const controller of pc.active) controller.abort();
    this.pcs.clear();
  }

  answer(callerId: string, call: LinkCall): Promise<LinkAnswer> {
    const refuse = (error: string): Promise<LinkAnswer> =>
      Promise.resolve({ type: 'answer', id: call.id, ok: false, error });
    const from = this.list.get(callerId);
    if (!from)
      return refuse(`This PC is not on ${this.ownName}’s list. Join again with a new link.`);
    if (!Object.hasOwn(LINK_CALLS, call.method))
      return refuse(`${this.ownName} can’t do “${call.method}” for another PC.`);
    const method = call.method as LinkMethod;
    const wanted = LINK_CALLS[method];
    if (wanted.ownOnly && !this.list.isOwn(callerId))
      return refuse(`Only a directly linked PC may use “${call.method}” on ${this.ownName}.`);
    if (!wanted.from.includes(from.kind))
      return refuse(
        `${from.name} is a ${from.kind}, so ${this.ownName} does nothing it asks. To change that, remove it and join it again as a computer.`,
      );
    const now = Date.now();
    const pc = this.pcs.get(callerId);
    const known = wanted.isList ? undefined : this.findKept(pc, call.id, now);
    if (known) return known;
    if (wanted.needsControl && !this.list.mayControl(callerId))
      return refuse(
        `${from.name} may not control ${this.ownName}. Turn “Can control this computer” on for it on ${this.ownName}.`,
      );
    if (this.isStale(call, pc, wanted.isList, now))
      return refuse(
        `The line to ${this.ownName} was lost, and it can’t tell whether it already did this. Check there before you ask again.`,
      );
    return (
      this.start(callerId, call, method, now) ??
      refuse(`${this.ownName} is busy. Try again in a moment.`)
    );
  }

  private findKept(pc: PcCalls | undefined, callId: string, now: number) {
    if (!pc) return undefined;
    for (const [id, { finishedAt }] of pc.calls)
      if (finishedAt !== null && finishedAt < now - KEEP_ANSWER_MS) pc.calls.delete(id);
    return pc.calls.get(callId)?.answer;
  }
  private isStale(call: LinkCall, pc: PcCalls | undefined, isList: boolean, now: number): boolean {
    if (call.startId !== this.startId || call.age > MAX_AGE_MS) return true;
    return (
      !isList &&
      pc !== undefined &&
      pc.evictedAt > 0 &&
      call.age > 0 &&
      now - call.age <= pc.evictedAt
    );
  }
  private start(callerId: string, call: LinkCall, method: LinkMethod, now: number) {
    const pc = this.pcs.get(callerId) ?? {
      calls: new Map(),
      active: new Set(),
      evictedAt: 0,
      running: 0,
      syncing: 0,
    };
    const { isList } = LINK_CALLS[method];
    if (isList ? pc.syncing >= MAX_SYNC_PER_PC : pc.running >= MAX_RUNNING_PER_PC) return null;
    this.pcs.set(callerId, pc);
    const controller = new AbortController();
    pc.active.add(controller);
    const answer = this.run(callerId, call, method, controller.signal);
    if (isList) {
      pc.syncing++;
      void answer.finally(() => {
        pc.active.delete(controller);
        pc.syncing--;
      });
      return answer;
    }
    const started: CallEntry = { answer, startedAt: now, finishedAt: null };
    pc.calls.set(call.id, started);
    pc.running++;
    void answer.finally(() => {
      pc.active.delete(controller);
      pc.running--;
      started.finishedAt = Date.now();
      trim(pc);
    });
    return answer;
  }

  private async run(
    callerId: string,
    call: LinkCall,
    method: LinkMethod,
    signal: AbortSignal,
  ): Promise<LinkAnswer> {
    try {
      const def = LINK_CALLS[method] as LinkCallEntry<z.ZodTypeAny, z.ZodTypeAny>;
      const parsed = def.input.safeParse(call.input);
      if (!parsed.success)
        throw new Error(`${this.ownName} did not understand this. Update DROIDEX on both PCs.`);
      const value: unknown = await def.run(
        { list: this.list, callerId, signal, refresh: this.onRefresh },
        parsed.data,
      );
      if (signal.aborted) throw new Error(`This PC is no longer on ${this.ownName}’s list.`);
      return { type: 'answer', id: call.id, ok: true, value };
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : `${this.ownName} could not do this.`;
      return { type: 'answer', id: call.id, ok: false, error: msg.slice(0, 2000) };
    }
  }
}
