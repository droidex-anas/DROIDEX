import { z } from 'zod';
import { signedListSchema } from '@droidex/protocol/wire';
import type { LinkAnswer, LinkCall, PcKind } from '@droidex/protocol/wire';
import type { PcList } from './pcList.js';

interface LinkCallEntry<Input extends z.ZodTypeAny, Output extends z.ZodTypeAny> {
  /** The kinds of PC that may use it. */
  from: readonly PcKind[];
  /** Whether it stops working for a computer that may no longer control this one. */
  needsControl: boolean;
  input: Input;
  output: Output;
  run: (list: PcList, input: z.output<Input>) => Promise<z.input<Output>>;
}

// Lets TypeScript check each `run` against the input and output beside it.
const entry = <Input extends z.ZodTypeAny, Output extends z.ZodTypeAny>(
  value: LinkCallEntry<Input, Output>,
) => value;

/** Everything a linked PC can ask for. What is not in this table does not exist for it. */
export const LINK_CALLS = {
  /** Answers with the time on this PC. */
  ping: entry({
    from: ['computer'],
    needsControl: true,
    input: z.null(),
    output: z.object({ at: z.number() }),
    run: () => Promise.resolve({ at: Date.now() }),
  }),
  'list.sync': entry({
    from: ['computer'],
    needsControl: false,
    input: signedListSchema,
    output: z.null(),
    run: async (list, input) => {
      await list.merge(input);
      return null;
    },
  }),
};
export type LinkMethod = keyof typeof LINK_CALLS;
export type LinkInput<M extends LinkMethod> = z.input<(typeof LINK_CALLS)[M]['input']>;
export type LinkOutput<M extends LinkMethod> = z.output<(typeof LINK_CALLS)[M]['output']>;

const MAX_RUNNING = 64;
const MAX_RUNNING_PER_PC = 16;
const MAX_SYNC_PER_PC = 4;
// A call sent again after this long is not started: its first answer may already
// be forgotten. So answers are kept for longer than that.
const MAX_AGE_MS = 5 * 60_000;
const KEEP_ANSWER_MS = 10 * 60_000;

interface Started {
  answer: Promise<LinkAnswer>;
  finishedAt: number | null;
}

/** Decides on every call that reaches this PC, and never starts the same one twice. */
export class CallDesk {
  /** New on every start, because what ran before is not remembered. */
  readonly startId = crypto.randomUUID();
  private readonly calls = new Map<string, Started>();
  private readonly runningByPc = new Map<string, number>();
  private readonly syncingByPc = new Map<string, number>();
  private running = 0;

  constructor(
    private readonly list: PcList,
    private readonly ownName: string,
  ) {}

  answer(callerId: string, call: LinkCall): Promise<LinkAnswer> {
    const refuse = (error: string): Promise<LinkAnswer> =>
      Promise.resolve({ type: 'answer', id: call.id, ok: false, error });

    const from = this.list.get(callerId);
    if (!from)
      return refuse(`This PC is not on ${this.ownName}’s list. Join again with a new link.`);
    if (!isLinkMethod(call.method))
      return refuse(`${this.ownName} can’t do “${call.method}” for another PC.`);
    const wanted = LINK_CALLS[call.method];
    if (!wanted.from.includes(from.kind))
      return refuse(
        `${from.name} is a ${from.kind}, so ${this.ownName} does nothing it asks. To change that, remove it and join it again as a computer.`,
      );

    this.forgetOld();
    const key = `${callerId} ${call.id}`;
    const known = this.calls.get(key);
    if (known) return known.answer;

    if (wanted.needsControl && !this.list.mayControl(callerId))
      return refuse(
        `${from.name} may not control ${this.ownName}. Turn “Can control this computer” on for it on ${this.ownName}.`,
      );
    if (call.startId !== this.startId || call.age > MAX_AGE_MS)
      return refuse(
        `The line to ${this.ownName} was lost, and it can’t tell whether it already did this. Check there before you ask again.`,
      );

    const isSync = call.method === 'list.sync';
    const counts = isSync ? this.syncingByPc : this.runningByPc;
    const pcCount = counts.get(callerId) ?? 0;
    if (
      isSync
        ? pcCount >= MAX_SYNC_PER_PC
        : pcCount >= MAX_RUNNING_PER_PC || this.running >= MAX_RUNNING
    )
      return refuse(`${this.ownName} is busy. Try again in a moment.`);

    const started: Started = { answer: this.run(call, call.method), finishedAt: null };
    this.calls.set(key, started);
    counts.set(callerId, pcCount + 1);
    if (!isSync) this.running++;
    void started.answer.then(() => {
      if (!isSync) this.running--;
      const left = (counts.get(callerId) ?? 1) - 1;
      if (left > 0) counts.set(callerId, left);
      else counts.delete(callerId);
      started.finishedAt = Date.now();
    });
    return started.answer;
  }

  private async run(call: LinkCall, method: LinkMethod): Promise<LinkAnswer> {
    try {
      const value = await runCall(method, this.list, call.input);
      return { type: 'answer', id: call.id, ok: true, value };
    } catch (cause) {
      return { type: 'answer', id: call.id, ok: false, error: this.explain(cause) };
    }
  }

  private explain(cause: unknown): string {
    if (cause instanceof z.ZodError)
      return `${this.ownName} did not understand this. Update DROIDEX on both PCs.`;
    const text = cause instanceof Error ? cause.message : `${this.ownName} could not do this.`;
    return text.slice(0, 2000);
  }

  private forgetOld(): void {
    const before = Date.now() - KEEP_ANSWER_MS;
    for (const [key, { finishedAt }] of this.calls)
      if (finishedAt !== null && finishedAt < before) this.calls.delete(key);
  }
}

function isLinkMethod(method: string): method is LinkMethod {
  return Object.hasOwn(LINK_CALLS, method);
}

// The table pairs each input with its own `run`, which one method name over the
// whole table no longer shows. Parsing the input first keeps the pair true.
function runCall(method: LinkMethod, list: PcList, input: unknown): Promise<unknown> {
  const { input: schema, run } = LINK_CALLS[method] as LinkCallEntry<z.ZodTypeAny, z.ZodTypeAny>;
  return run(list, schema.parse(input));
}
