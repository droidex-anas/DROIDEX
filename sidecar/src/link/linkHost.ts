import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import type { PcKind, YourPcs, YourPcsAnswers, YourPcsRequest } from '@droidex/protocol/wire';
import { asError, errMsg } from '../errors.js';
import type { DesktopLinkKeyStore } from '../linkKeyStore.js';
import { RunError } from '../runs/git.js';
import type { RunHost } from '../runs/runHost.js';
import type { LinkedPc, LinkedPcs, RunMethod } from '../runs/runLink.js';
import { Refused, Unreachable } from './dialPc.js';
import { isDamagedList, type linkFile } from './linkFile.js';
import { sharedUserSchema, type LinkedUser, type UserLinks } from './linkedUser.js';
import { MyPcs } from './myPcs.js';
import { Declined } from './pcLink.js';

// A link works for ten minutes. A PC that is alone stays reachable a little longer.
const ALONE_MS = 11 * 60_000;
const ANSWER_MS = 10_000;

const savedSchema = z.object({ added: z.array(z.unknown()) });

const inPlainWords = (error: unknown) =>
  isDamagedList(error)
    ? new Error('The list of your PCs is damaged. Start over and link this PC again.')
    : error;

interface Options {
  name: string;
  relayUrl: string;
  keys: DesktopLinkKeyStore;
  file: ReturnType<typeof linkFile>;
  onChange: (state: YourPcs) => void;
  user: LinkedUser;
  runs?: RunHost;
}

/**
 * The links of the PC this engine runs on. Without any linked PC there is no line to
 * the relay, and the key is neither made nor read.
 */
export class LinkHost implements LinkedPcs {
  private pcs: MyPcs | undefined;
  private opening: Promise<MyPcs> | undefined;
  private problem: string | null = null;
  private joining: YourPcs['joining'] = null;
  private readonly answered = new Map<string, boolean>();
  private alone: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  /** The computers that have what this one has to say about the user. */
  private readonly synced = new Set<string>();

  constructor(private readonly options: Options) {
    options.user.onChange(() => {
      this.synced.clear();
      if (this.pcs) this.shareUser(this.pcs, this.pcs.list.pcs);
    });
  }

  /** Opens the links if another PC is linked. What goes wrong is part of the state. */
  async start(): Promise<void> {
    try {
      const saved = await this.options.file.loadList();
      if (saved && savedSchema.parse(JSON.parse(saved)).added.length > 0) await this.open();
      else await this.follow({ status: 'left', linkedPcs: 0 });
    } catch (error) {
      this.problem = errMsg(inPlainWords(error));
      this.changed();
    }
  }

  stop(): void {
    this.stopped = true;
    this.close();
  }

  handle<R extends YourPcsRequest>(request: R): Promise<YourPcsAnswers[R['type']]>;
  async handle(request: YourPcsRequest): Promise<YourPcsAnswers[YourPcsRequest['type']]> {
    switch (request.type) {
      case 'state':
        void this.askAgain();
        return this.state;
      case 'invite':
        return this.invite(request.kind);
      case 'join':
        return this.join(request.link);
      case 'allow':
        return { untold: await this.linked.allow(request.id) };
      case 'remove':
        return this.linked.remove(request.id);
      case 'control':
        await this.linked.list.setMayControl(request.id, request.allowed);
        // The list itself only reports who joins and leaves.
        this.linked.list.onChange();
        return null;
      case 'ping': {
        const startedAt = performance.now();
        await this.linked.call(request.id, 'ping', null);
        return { ms: Math.round(performance.now() - startedAt) };
      }
      case 'leave':
        await this.leave();
        return null;
    }
  }

  /** The linked PCs, each asked whether it is on. */
  async list(): Promise<LinkedPc[]> {
    const { pcs } = this;
    if (!pcs) return [];
    return Promise.all(
      pcs.list.pcs.map(async ({ id, name, kind }) => ({
        id,
        name,
        kind,
        ...(await this.look(pcs, id)),
      })),
    );
  }

  hasPcs(): boolean {
    return this.opening !== undefined;
  }

  /**
   * Asks another PC to run something. A `RunError` is its final no; after any other
   * error the call may be repeated. Once `signal` aborts nobody waits here, but the
   * call may still run there.
   */
  async call(
    pcId: string,
    method: RunMethod,
    input: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    signal?.throwIfAborted();
    const answer = this.ask(pcId, method, input);
    if (!signal) return answer;
    return new Promise((resolve, reject) => {
      const abort = () => {
        reject(asError(signal.reason));
      };
      signal.addEventListener('abort', abort);
      answer.then(resolve, reject).finally(() => {
        signal.removeEventListener('abort', abort);
      });
    });
  }

  private async ask(pcId: string, method: RunMethod, input: unknown): Promise<unknown> {
    // A run from before a restart may ask before the links are open again.
    if (!this.pcs && !this.stopped) await this.start();
    const { pcs } = this;
    try {
      return await this.linked.call(pcId, method, input);
    } catch (error) {
      // A run that goes on while DROIDEX restarts here, or can't open the links yet, is
      // asked about again afterwards.
      const isGone = !this.stopped && !this.problem && !pcs?.list.get(pcId);
      const isFinal = isGone || error instanceof Declined || error instanceof Refused;
      throw isFinal ? new RunError('INVALID_INPUT', errMsg(error)) : error;
    }
  }

  private get linked(): MyPcs {
    if (!this.pcs) throw new Error(this.problem ?? 'No other PC is linked with this one yet.');
    return this.pcs;
  }

  private get state(): YourPcs {
    const { pcs } = this;
    return {
      name: this.options.name,
      kind: pcs?.kind ?? 'computer',
      pcs: (pcs?.list.pcs ?? []).map(({ id, name, kind }) => ({
        id,
        name,
        kind,
        isOn: pcs?.hasLink(id) ? true : (this.answered.get(id) ?? null),
        canControl: pcs?.list.mayControl(id) ?? false,
      })),
      waiting: pcs?.waiting ?? [],
      joining: this.joining,
      isRemoved: pcs?.isRemoved ?? false,
      problem: this.problem,
    };
  }

  private changed(): void {
    if (this.stopped) return;
    this.options.onChange(this.state);
    this.closeWhenAlone();
    if (this.pcs) this.followUser(this.pcs);
  }

  private followUser(pcs: MyPcs): void {
    void this.follow(this.userLinks(pcs));
    // A computer that was away learns what changed as soon as there is a link.
    for (const { id } of pcs.list.pcs) if (!pcs.hasLink(id)) this.synced.delete(id);
    this.shareUser(
      pcs,
      pcs.list.pcs.filter(({ id }) => pcs.hasLink(id)),
    );
  }

  /** What fails is repeated with the next change, and when DROIDEX starts. */
  private follow(links: UserLinks): Promise<void> {
    if (links.linkedPcs === 0 && links.status !== 'joining')
      this.options.runs?.deleteCopies().catch((error: unknown) => {
        console.error('The project copies could not be deleted:', errMsg(error));
      });
    return this.options.user.follow(links).catch((error: unknown) => {
      console.error('The user ID does not follow the links:', errMsg(error));
    });
  }

  private userLinks(pcs: MyPcs): UserLinks {
    const linkedPcs = pcs.list.pcs.length;
    if (pcs.isRemoved) return { status: 'left', linkedPcs: 0 };
    if (this.joining) return { status: 'joining', linkedPcs };
    if (pcs.kind === 'worker') return { status: 'worker', linkedPcs };
    const isJoined = pcs.list.pcs.some(({ kind }) => kind === 'computer');
    return { status: isJoined ? 'joined' : 'alone', linkedPcs };
  }

  private shareUser(pcs: MyPcs, others: readonly { id: string; kind: PcKind }[]): void {
    if (pcs.kind === 'worker') return;
    for (const { id, kind } of others) {
      if (kind === 'worker' || this.synced.has(id)) continue;
      this.synced.add(id);
      this.syncUser(pcs, id).catch(() => this.synced.delete(id));
    }
  }

  private async syncUser(pcs: MyPcs, id: string): Promise<void> {
    const { user } = this.options;
    const theirs = await pcs.call(id, 'user.sync', await user.sync(null));
    if (this.pcs === pcs) await user.sync(sharedUserSchema.parse(theirs));
  }

  private open(): Promise<MyPcs> {
    const { name, relayUrl, runs, user, keys, file } = this.options;
    const onChange = () => {
      this.changed();
    };
    this.opening ??= MyPcs.open(
      { name, relayUrl, runs, user, onChange },
      { ...keys, ...file },
    ).then(
      (pcs) => {
        if (this.stopped) {
          pcs.stop();
          throw new Error('DROIDEX is shutting down.');
        }
        this.pcs = pcs;
        this.problem = null;
        this.changed();
        return pcs;
      },
      (error: unknown) => {
        this.opening = undefined;
        throw inPlainWords(error);
      },
    );
    return this.opening;
  }

  /** Ready to link: with a new key if its own was removed, which can never link again. */
  private async ready(): Promise<MyPcs> {
    const pcs = await this.open();
    const isLostWorker = pcs.kind === 'worker' && pcs.list.pcs.length === 0;
    if (!pcs.isRemoved && !isLostWorker) return pcs;
    await this.leave();
    return this.open();
  }

  private async invite(kind: PcKind): Promise<string> {
    const pcs = await this.ready();
    try {
      return await pcs.invite(kind);
    } finally {
      this.closeWhenAlone();
    }
  }

  private async join(link: string): Promise<{ name: string; kind: PcKind }> {
    if (this.joining) throw new Error('This PC is already using a link.');
    const setJoining = (joining: YourPcs['joining']) => {
      this.joining = joining;
      this.changed();
    };
    setJoining('connecting');
    try {
      const pcs = await this.ready();
      // Saved before anything can arrive, so a crash never counts under the old user ID.
      await this.options.user.follow({ status: 'joining', linkedPcs: 0 });
      return await pcs.join(link, () => {
        setJoining('waiting');
      });
    } finally {
      setJoining(null);
    }
  }

  /** Forgets every PC and this PC's key, also one that can't be read. */
  private async leave(): Promise<void> {
    await this.opening?.catch(() => undefined);
    await this.options.keys.deleteKey();
    await this.options.file.deleteList();
    this.close();
    await this.follow({ status: 'left', linkedPcs: 0 });
    this.problem = null;
    this.changed();
  }

  private close(): void {
    clearTimeout(this.alone);
    this.pcs?.stop();
    this.pcs = undefined;
    this.opening = undefined;
    this.answered.clear();
  }

  private closeWhenAlone(): void {
    clearTimeout(this.alone);
    const { pcs } = this;
    if (!pcs || pcs.list.pcs.length > 0 || pcs.waiting.length > 0 || this.joining) return;
    this.alone = setTimeout(() => {
      this.close();
    }, ALONE_MS).unref();
  }

  private async askAgain(): Promise<void> {
    if (this.problem) await this.start();
    await this.list();
  }

  /** A PC that refuses the ping is on, too. */
  private async look(pcs: MyPcs, id: string): Promise<Pick<LinkedPc, 'online' | 'load'>> {
    const answer = pcs.call(id, 'ping', null).then(
      (load) => ({ online: true, load }),
      (error: unknown) => ({ online: !(error instanceof Unreachable) }),
    );
    const off = delay(ANSWER_MS, { online: false }, { ref: false });
    const seen = await Promise.race([answer, off]);
    if (pcs === this.pcs && pcs.list.get(id) && this.answered.get(id) !== seen.online) {
      this.answered.set(id, seen.online);
      this.changed();
    }
    return seen;
  }
}
