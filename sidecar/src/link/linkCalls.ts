import {
  assertMessageSize,
  LINK_CALL_ID_PATTERN,
  LINK_MAX_ANSWER_BYTES,
  parseListSyncInput,
  parsePingInput,
  type ListSyncInput,
  type ListSyncOutput,
  type PcInfo,
  type PcKind,
  type PingInput,
  type PingOutput,
} from '../../../packages/protocol/src/link.js';
import type { PcList } from './pcList.js';

export interface LinkCallContext {
  from: PcInfo;
  callId: string;
  pcList: PcList;
  progress: (value: unknown) => void;
}

export interface LinkCallDef {
  readonly from: readonly PcKind[];
  readonly requiresControl: boolean;
  readonly run: (rawInput: unknown, ctx: LinkCallContext) => Promise<unknown>;
}

export function defineLinkCall<Input, Output>(spec: {
  from: readonly PcKind[];
  requiresControl: boolean;
  parse: (input: unknown) => Input;
  run: (input: Input, ctx: LinkCallContext) => Promise<Output>;
}): LinkCallDef {
  return {
    from: spec.from,
    requiresControl: spec.requiresControl,
    run: (rawInput, ctx) => spec.run(spec.parse(rawInput), ctx),
  };
}

function runPing(_input: PingInput, ctx: LinkCallContext): Promise<PingOutput> {
  return Promise.resolve({ pong: true, at: Date.now(), from: ctx.pcList.me.name });
}

async function runListSync(input: ListSyncInput, ctx: LinkCallContext): Promise<ListSyncOutput> {
  await ctx.pcList.mergeRemoteList(ctx.from.id, input.list, input.mayControl);
  return {
    list: ctx.pcList.exportListFor(ctx.from.kind),
    mayControl: ctx.pcList.mayControl(ctx.from.id),
  };
}

/**
 * Single table of calls accepted over a PC link.
 * Everything not listed here (including all REMOTE_DESKTOP_METHODS) is refused.
 */
export const LINK_CALLS: Readonly<Record<string, LinkCallDef>> = Object.freeze({
  ping: defineLinkCall({
    from: ['computer'],
    requiresControl: true,
    parse: parsePingInput,
    run: runPing,
  }),
  'list.sync': defineLinkCall({
    from: ['computer'],
    requiresControl: false,
    parse: parseListSyncInput,
    run: runListSync,
  }),
});

type SeenCall =
  | { status: 'running'; promise: Promise<unknown> }
  | { status: 'done'; ok: true; value: unknown }
  | { status: 'done'; ok: false; error: string };

const MAX_SEEN_CALLS = 2_000;

/**
 * Authorizes every incoming call against LINK_CALLS, PcList, and mayControl,
 * and deduplicates call IDs so a repeated call never runs twice.
 */
export class CallDispatcher {
  private readonly seen = new Map<string, SeenCall>();

  constructor(
    private readonly pcList: PcList,
    private readonly calls: Readonly<Record<string, LinkCallDef>> = LINK_CALLS,
  ) {}

  async dispatch(
    fromId: string,
    callId: string,
    method: string,
    rawArgs: unknown,
    progress: (value: unknown) => void,
  ): Promise<unknown> {
    if (!LINK_CALL_ID_PATTERN.test(callId)) {
      throw new Error('Invalid call id.');
    }
    if (fromId === this.pcList.me.id) {
      throw new Error('A PC cannot call itself over a link.');
    }
    if (this.pcList.isRemoved(fromId)) {
      throw new Error('This PC was removed and is refused all calls.');
    }
    const from = this.pcList.getActive(fromId);
    if (!from) {
      throw new Error('This PC is not on the trusted list.');
    }

    const def = Object.hasOwn(this.calls, method) ? this.calls[method] : undefined;
    if (!def) {
      throw new Error(`Call "${method}" is not available over a PC link.`);
    }
    if (!def.from.includes(from.kind)) {
      throw new Error(`${from.name} (${from.kind}) is not allowed to call "${method}".`);
    }
    if (def.requiresControl && !this.pcList.mayControl(from.id)) {
      throw new Error(
        `Control from ${from.name} is turned off on ${this.pcList.me.name}. Turn it on to allow new calls.`,
      );
    }

    const key = `${from.id}:${callId}`;
    const existing = this.seen.get(key);
    if (existing) {
      if (existing.status === 'running') return existing.promise;
      if (existing.ok) return existing.value;
      throw new Error(existing.error);
    }

    const runPromise = (async () => {
      try {
        const result = await def.run(rawArgs, {
          from,
          callId,
          pcList: this.pcList,
          progress,
        });
        assertMessageSize(result, LINK_MAX_ANSWER_BYTES);
        this.recordSeen(key, { status: 'done', ok: true, value: result });
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        this.recordSeen(key, { status: 'done', ok: false, error: message });
        throw new Error(message);
      }
    })();

    this.recordSeen(key, { status: 'running', promise: runPromise });
    return runPromise;
  }

  private recordSeen(key: string, entry: SeenCall): void {
    this.seen.delete(key);
    this.seen.set(key, entry);
    if (this.seen.size > MAX_SEEN_CALLS) {
      for (const [oldestKey, oldest] of this.seen) {
        if (oldest.status === 'done') {
          this.seen.delete(oldestKey);
          break;
        }
      }
    }
  }
}
