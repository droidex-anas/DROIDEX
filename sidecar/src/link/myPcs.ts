import { setTimeout as delay } from 'node:timers/promises';
import * as wire from '@droidex/protocol/wire';
import { randomNonce, signIdentity } from '../../../packages/remote/src/index.js';
import { errMsg } from '../errors.js';
import type { RunHost } from '../runs/runHost.js';
import { claimHandle } from '../remote/relayConnection.js';
import {
  dialPc,
  IncomingLinks,
  readHello,
  Refused,
  Unreachable,
  type ProvenCaller,
} from './dialPc.js';
import * as calls from './linkCalls.js';
import { findPc, showCodes, type FoundPc, type OtherPc, type Showing } from './linkCode.js';
import type { LinkedUser } from './linkedUser.js';
import { LinkStore, pcAddress, type LinkStorage } from './linkStore.js';
import { PipeClosed, type PcLink } from './pcLink.js';
import { PcList } from './pcList.js';

const COME_BACK_MS = 60_000;
const HELD_MS = 5_000;
const RETRY_MS = 500;
const TELL_MS = 10_000;
const ADD_MS = 90_000;
const ASK_FIRST_MS = 500;
const ASK_OFF_MS = 60_000;
const ASK_MAX_MS = 10 * 60_000;
const MAX_LINKS_PER_PC = 4;

const refusal = (reason: string, notListed = false): wire.LinkRefused => ({
  type: 'refused',
  reason,
  ...(notListed ? { notListed: true } : {}),
});

interface LetIn {
  id: string;
  /** Settles once it is on the saved list. */
  saved: Promise<void>;
}
/** A PC that the user has said yes to. */
interface Invited {
  name: string;
  kind: wire.PcKind;
  onLetIn: (pc: LetIn) => void;
}
interface ShowCodeOptions {
  kind: wire.PcKind;
  /** Null when no code is shown any more. */
  onShow: (showing: Showing | null) => void;
  /** Runs what links this PC, once the user has said yes. */
  whileJoining?: (join: () => Promise<OtherPc>) => Promise<OtherPc>;
}

interface Options {
  relayUrl: string;
  name: string;
  /** What this PC does when another one asks it to run something. */
  runs?: RunHost;
  user?: Pick<LinkedUser, 'sync'>;
  /** The list or an open link changed. */
  onChange?: () => void;
}

export class MyPcs {
  readonly list: PcList;
  private readonly desk: calls.CallDesk;
  private readonly incoming: IncomingLinks<ProvenCaller>;
  private readonly links = new Set<PcLink>();
  private readonly dialling = new Map<string, Promise<PcLink>>();
  /** By the secret each of them joins with. */
  private readonly invited = new Map<string, Invited>();
  private showing = new AbortController();
  private finding = new AbortController();
  private found?: FoundPc;
  private readonly stopping = new AbortController();
  private readonly pageReads = new Map<string, Promise<void>>();
  private readonly askTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private pagesReady: Promise<void> = Promise.resolve();
  private releaseInitialGate?: () => void;
  private listed: string[];
  private runsEnded: Promise<unknown> = Promise.resolve();
  private constructor(
    private readonly relayUrl: string,
    readonly name: string,
    private readonly store: LinkStore,
    private readonly onChange: () => void,
    private readonly runs: RunHost | undefined,
    user: Options['user'],
  ) {
    this.list = new PcList(store, this.dropUnlisted.bind(this));
    this.listed = this.list.pcs.map(({ id }) => id);
    this.list.onChange = () => {
      this.endRunsOfUnlisted();
      this.onChange();
    };
    const services = { runs: runs?.handlers, user, stopped: this.stopping.signal };
    this.desk = new calls.CallDesk(this.list, name, services, async (callerId) => {
      await this.fetchPage(callerId);
      await this.runsEnded;
    });
    if (this.list.ownComputers.length > 0) {
      this.pagesReady = new Promise<void>((resolve) => {
        this.releaseInitialGate = resolve;
      });
    }
    const { identity } = store;
    this.incoming = new IncomingLinks({
      relayUrl,
      address: pcAddress(identity.id),
      identity,
      signal: this.stopping.signal,
      prove: readHello,
      admit: this.admit.bind(this),
      onConnected: this.onConnected.bind(this),
    });
  }
  static async open(
    { relayUrl, name, runs, user, onChange = () => undefined }: Options,
    storage: LinkStorage,
  ) {
    const store = await LinkStore.open(storage);
    const pcs = new MyPcs(relayUrl, wire.pcNameSchema.parse(name), store, onChange, runs, user);
    if (pcs.store.state.claimed) pcs.incoming.relay.start();
    return pcs;
  }
  get kind(): wire.PcKind {
    return this.store.state.kind;
  }
  get isRemoved(): boolean {
    return this.list.isRemoved;
  }
  hasLink(pcId: string): boolean {
    return this.linksFor(pcId).length > 0;
  }
  stop(): void {
    this.stopping.abort();
    this.clearAsks();
    this.releaseInitialGate?.();
    this.incoming.relay.stop();
    for (const link of this.links) link.close();
    this.links.clear();
  }
  /**
   * Shows codes until the user has added this PC on a computer, and returns that computer. Null
   * after `hideCode`, or when codes are shown again.
   */
  async showCode({ kind, onShow, whileJoining = (join) => join() }: ShowCodeOptions) {
    this.checkMayJoin();
    this.hideCode();
    const showing = (this.showing = new AbortController());
    const show = (now: Showing | null) => {
      if (this.showing === showing) onShow(now);
    };
    return showCodes({
      relayUrl: this.relayUrl,
      name: this.name,
      kind,
      signal: AbortSignal.any([showing.signal, this.stopping.signal]),
      onShow: show,
      join: (invitation) => whileJoining(() => this.join(invitation, kind)),
    }).finally(() => {
      show(null);
    });
  }
  hideCode(): void {
    this.showing.abort();
  }
  /** Finds the PC that shows this code. It learns the name of this one, and waits for `add`. */
  async find(code: string): Promise<OtherPc & { note: string | null }> {
    if (this.kind !== 'computer')
      throw new Error(`${this.name} is a worker. Type the code on a computer.`);
    this.dropFound();
    this.finding = new AbortController();
    const signal = AbortSignal.any([this.finding.signal, this.stopping.signal]);
    const found = await findPc(code, { relayUrl: this.relayUrl, name: this.name, signal });
    this.found = found;
    const { parent } = this.list;
    const note = parent
      ? `PCs you added on ${parent.name} won't see this one. To have them all see each other, add it on ${parent.name}.`
      : null;
    return { name: found.name, kind: found.kind, note };
  }
  dropFound(): void {
    this.finding.abort();
    this.found = undefined;
  }
  /** Adds the PC that was found, and tells the others. */
  async add(): Promise<OtherPc & { id: string; untold: string[] }> {
    const { found } = this;
    if (!found) throw new Error('Type the code of the new PC first.');
    this.found = undefined;
    // So `dropFound` and the next `find` leave this one alone.
    this.finding = new AbortController();
    const { name, kind, pipe } = found;
    const secret = randomNonce();
    const deadline = setTimeout(pipe.close.bind(pipe), ADD_MS);
    try {
      await this.goOnline();
      const letIn = new Promise<LetIn>((resolve) => {
        this.invited.set(secret, { name, kind, onLetIn: resolve });
      });
      pipe.send({ id: this.store.identity.id, secret } satisfies wire.Invitation);
      // Once it is let in, this line may drop.
      const { id, saved } = await Promise.race([letIn, this.readRefusal(found)]);
      await saved;
      const untold = await this.tellOwn(id);
      return { id, name: this.list.get(id)?.name ?? name, kind, untold };
    } finally {
      clearTimeout(deadline);
      this.invited.delete(secret);
      pipe.close();
    }
  }
  private async readRefusal({ name, pipe }: FoundPc): Promise<never> {
    const said = await pipe.next().catch(() => {
      throw new Error(`The line to ${name} was lost. Type the code it shows now.`);
    });
    throw new Error(wire.linkRefusedSchema.parse(said).reason);
  }
  private async goOnline(): Promise<void> {
    const { identity, state } = this.store;
    if (!state.claimed) {
      await claimHandle(this.relayUrl, pcAddress(identity.id), identity);
      await this.store.change((draft) => {
        if (!this.stopping.signal.aborted) draft.claimed = true;
      });
    }
    await this.incoming.goOnline();
  }
  private checkMayJoin(): void {
    const { parent } = this.list;
    if (parent)
      throw new Error(
        `${this.name} is already linked to ${parent.name}. Remove ${parent.name} first.`,
      );
  }
  /** What it throws is read on the computer that adds this PC. */
  private async join({ id, secret }: wire.Invitation, shownAs: wire.PcKind): Promise<OtherPc> {
    if (id === this.store.identity.id)
      throw new Error('This PC shows that code itself. Type it on the other one.');
    this.checkMayJoin();
    if (this.list.isChild(id))
      throw new Error(`${this.name} can’t join a computer that it added itself.`);
    await this.goOnline();
    const { pipe, key, welcome } = await this.comeBack(
      () => this.dial({ id, name: 'The other computer' }, secret),
      `${this.name} lost the line while it was added. Type the code it shows now.`,
    );
    const { name, kind, startId } = welcome;
    try {
      if (kind !== shownAs) throw new Error(`${this.name} is already linked as a ${kind}.`);
      await this.list.joinAs(kind, { key, name });
    } catch (error) {
      pipe.close();
      throw error;
    }
    // Another code may be shown since the user said yes.
    this.hideCode();
    this.openLink(id, startId, pipe);
    if (this.kind === 'computer') void this.tellOwn(id);
    return { name, kind };
  }
  async remove(id: string): Promise<{ untold: string[]; linkedThere: string[] }> {
    const child = this.list.isChild(id) ? this.list.get(id) : undefined;
    const linkedThere = await this.list.remove(id);
    const goodbye = refusal('This PC is no longer on the list.', true);
    const [untold, toldChild] = await Promise.all([
      this.kind === 'computer' ? this.tellOwn() : Promise.resolve<string[]>([]),
      child ? this.tellRemoved(child, goodbye) : Promise.resolve(true),
    ]);
    if (child && !toldChild) untold.push(child.name);
    return { untold, linkedThere };
  }
  async call<M extends calls.LinkMethod>(
    pcId: string,
    method: M,
    input: calls.LinkInput<M>,
  ): Promise<calls.LinkOutput<M>> {
    const id = crypto.randomUUID();
    const sentAt = Date.now();
    let link = await this.linkTo(pcId);
    const { startId } = link;
    const value = await this.comeBack(async () => {
      if (link.closed) link = await this.linkTo(pcId);
      return link.call({ id, method, input, startId, age: Math.max(0, Date.now() - sentAt) });
    }, 'The line to the other PC was lost and did not come back. It may still have done this, so check there before you ask again.');
    const parsed = calls.LINK_CALLS[method].output.safeParse(value);
    if (!parsed.success)
      throw new Error('The other PC sent an answer this one did not understand.');
    return parsed.data;
  }
  private onConnected(): void {
    const refresh =
      this.kind === 'computer' ? this.refreshOwnPages() : this.tellOwn().then(() => undefined);
    this.pagesReady = refresh;
    const release = this.releaseInitialGate;
    if (release) {
      this.releaseInitialGate = undefined;
      void refresh.finally(release);
    }
    if (this.kind === 'computer') void this.tellOwn();
  }
  private async refreshOwnPages(): Promise<void> {
    await Promise.allSettled(this.list.ownComputers.map((pc) => this.fetchPage(pc.id)));
  }
  private linksFor(pcId: string): PcLink[] {
    for (const link of this.links) if (link.closed) this.links.delete(link);
    return [...this.links].filter((link) => link.pcId === pcId);
  }
  private async comeBack<T>(step: () => Promise<T>, gaveUp: string): Promise<T> {
    let lostAt: number | null = null;
    let pauseMs = RETRY_MS;
    for (;;) {
      const startedAt = Date.now();
      let wait = 0;
      try {
        return await step();
      } catch (error) {
        const now = Date.now();
        if (error instanceof PipeClosed) {
          if (lostAt === null || now - startedAt > HELD_MS) {
            lostAt = now;
            pauseMs = RETRY_MS;
          }
        } else if (lostAt === null || !(error instanceof Unreachable)) throw error;
        const left = COME_BACK_MS - (now - lostAt);
        if (this.stopping.signal.aborted || left <= 0) throw new Error(gaveUp);
        wait = Math.min(pauseMs, left);
      }
      await delay(wait, undefined, { signal: this.stopping.signal, ref: false }).catch(() => {
        throw new Error(gaveUp);
      });
      pauseMs *= 2;
    }
  }
  private async admit({ id, hello }: ProvenCaller, pipe: PcLink, letThrough: () => void) {
    try {
      if (hello.join) {
        await this.admitJoin(id, hello.join, hello.key);
      } else {
        if (!this.list.isOwn(id)) await this.pagesReady;
        if (!this.list.get(id))
          throw new Refused('This PC is not on the list. Add it again with a new code.', true);
      }
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      await pipe.closeWith(refusal(error.message, error.notListed));
      return;
    }
    const pc = this.list.get(id);
    if (!pc || pipe.closed) {
      pipe.close();
      return;
    }
    letThrough();
    const { name, desk } = this;
    const welcome: wire.LinkGreeting = {
      type: 'welcome',
      name,
      kind: pc.kind,
      startId: desk.startId,
    };
    pipe.send(welcome);
    this.openLink(id, hello.startId, pipe);
  }
  /** Lets a PC in that the user has just said yes to, or that is on the list already. */
  private async admitJoin(id: string, secret: string, key: wire.PcKey): Promise<void> {
    const invited = this.invited.get(secret);
    if (this.list.isParent(id))
      throw new Refused('This computer is already the parent of this PC.');
    const existing = this.list.isChild(id) ? this.list.get(id) : undefined;
    if (!invited) {
      if (existing) return;
      throw new Refused('This code was already used. Type a new one.');
    }
    const { name, kind, onLetIn } = invited;
    if (existing && existing.kind !== kind)
      throw new Refused(
        `${existing.name} is already linked as a ${existing.kind}. Remove it on ${this.name} first, then add it again.`,
      );
    // Not before this, since a PC whose line drops before it hears a no asks again.
    this.invited.delete(secret);
    const saved = this.list.add({ key, name, kind }).catch((error: unknown) => {
      throw new Refused(errMsg(error));
    });
    onLetIn({ id, saved });
    await saved;
  }
  private linkTo(pcId: string, ask = true): Promise<PcLink> {
    const open = this.linksFor(pcId).at(-1);
    if (open) return Promise.resolve(open);
    const active = this.dialling.get(pcId);
    if (active) return active;
    const promise = (async () => {
      const pc = this.list.get(pcId);
      if (!pc)
        throw new Error(
          this.isRemoved && this.list.pcs.length === 0
            ? 'This PC was removed from the list.'
            : `This PC is not on ${this.name}’s list.`,
        );
      try {
        const { pipe, welcome } = await this.dial(pc);
        return this.openLink(pcId, welcome.startId, pipe, ask);
      } catch (error) {
        if (error instanceof Refused && error.notListed && this.list.isParent(pcId))
          await this.handleThrownOut(pcId);
        throw error;
      }
    })().finally(() => {
      this.dialling.delete(pcId);
    });
    this.dialling.set(pcId, promise);
    return promise;
  }
  private openLink(pcId: string, startId: string, pipe: PcLink, ask = true): PcLink {
    if (this.stopping.signal.aborted || !this.list.get(pcId)) {
      pipe.close();
      throw new Error('This PC is no longer linked.');
    }
    const existing = this.linksFor(pcId);
    while (existing.length >= MAX_LINKS_PER_PC) {
      const oldest = existing.shift();
      if (oldest) {
        oldest.close();
        this.links.delete(oldest);
      }
    }
    pipe.attach(pcId, startId, {
      answer: async (call) => {
        if (!this.list.isOwn(pcId)) await this.pagesReady;
        if (call.method.startsWith('list.') && !this.list.isOwn(pcId))
          pipe.send(refusal('This PC is no longer linked here.', true));
        return this.desk.answer(pcId, call);
      },
      refused: ({ notListed }) => {
        if (notListed && this.list.isParent(pcId))
          void this.handleThrownOut(pcId).catch(() => undefined);
      },
    });
    this.links.add(pipe);
    this.onChange();
    // Skip when askAgain itself opened this line, or each repeat would restart with the short pause.
    if (ask && this.list.isOwn(pcId)) void this.askAgain(pcId);
    return pipe;
  }
  private async callList(pcId: string, method: 'list.page' | 'list.refresh') {
    const link = await this.linkTo(pcId, method === 'list.page' && this.kind === 'computer');
    const deadline = setTimeout(link.close.bind(link), TELL_MS);
    const raw = await link
      .call({ id: crypto.randomUUID(), method, input: null, startId: link.startId, age: 0 })
      .finally(() => {
        clearTimeout(deadline);
      });
    return { link, raw };
  }
  private fetchPage(pcId: string): Promise<void> {
    const read = async () => {
      const { link, raw } = await this.callList(pcId, 'list.page');
      const parsed = wire.pageSchema.safeParse(raw);
      if (!parsed.success) {
        link.close();
        throw new Error('The other PC sent a page this one did not understand.');
      }
      const saved = await this.list.savePage(
        pcId,
        parsed.data,
        () => this.pageReads.get(pcId) === run,
      );
      if (!saved) {
        const newest = this.pageReads.get(pcId);
        if (newest && newest !== run) await newest;
      }
    };
    const run = read();
    this.pageReads.set(pcId, run);
    return run;
  }
  private async handleThrownOut(parentId: string): Promise<void> {
    if (!(await this.list.thrownOut(parentId))) return;
    if (this.kind === 'computer') void this.tellOwn();
  }
  private async tellRemoved(
    child: { id: string; name: string },
    goodbye: wire.LinkRefused,
  ): Promise<boolean> {
    try {
      const { pipe } = await this.dial(child);
      await pipe.closeWith(goodbye);
      return true;
    } catch (error) {
      return error instanceof Refused && error.notListed;
    }
  }
  private canAsk(pcId: string): boolean {
    return !this.stopping.signal.aborted && this.list.isOwn(pcId);
  }
  private async askAgain(pcId: string, delay = ASK_FIRST_MS): Promise<boolean> {
    this.stopAsk(pcId);
    if (!this.canAsk(pcId)) return true;
    try {
      if (this.kind === 'computer') await this.callList(pcId, 'list.refresh');
      else await this.fetchPage(pcId);
      if (this.list.isParent(pcId) && !this.askTimers.has(pcId))
        this.askLater(pcId, ASK_MAX_MS, ASK_FIRST_MS);
      return true;
    } catch (error) {
      const wait =
        error instanceof Unreachable || error instanceof Refused
          ? Math.max(delay, ASK_OFF_MS)
          : delay;
      this.askLater(pcId, wait, wait * 2);
      return false;
    }
  }
  private askLater(pcId: string, wait: number, next: number): void {
    if (!this.canAsk(pcId)) return;
    this.stopAsk(pcId);
    const timer = setTimeout(() => {
      this.askTimers.delete(pcId);
      void this.askAgain(pcId, Math.min(next, ASK_MAX_MS));
    }, wait).unref();
    this.askTimers.set(pcId, timer);
  }
  private stopAsk(pcId: string): void {
    clearTimeout(this.askTimers.get(pcId));
    this.askTimers.delete(pcId);
  }
  private clearAsks(): void {
    for (const timer of this.askTimers.values()) clearTimeout(timer);
    this.askTimers.clear();
  }
  private async tellOwn(skip?: string): Promise<string[]> {
    const untold: string[] = [];
    await Promise.all(
      this.list.ownEntries
        .filter((pc) => pc.id !== skip)
        .map(async ({ id }) => {
          const name = this.list.get(id)?.name ?? id;
          if (!(await this.askAgain(id))) untold.push(name);
        }),
    );
    return untold;
  }
  private dropUnlisted(): void {
    for (const id of [...this.askTimers.keys()]) if (!this.list.isOwn(id)) this.stopAsk(id);
    for (const id of [...this.pageReads.keys()])
      if (!this.list.isOwn(id)) this.pageReads.delete(id);
    for (const link of [...this.links]) {
      if (link.closed || !this.list.get(link.pcId)) {
        this.links.delete(link);
        link.close();
      }
    }
  }
  /** Only who is off the saved list: a PC that can't be reached stays on it. */
  private endRunsOfUnlisted(): void {
    const before = this.listed;
    this.listed = this.list.pcs.map(({ id }) => id);
    for (const id of before) {
      if (this.listed.includes(id) || !this.runs) continue;
      const ended = this.runs.endRunsOf(id).catch((error: unknown) => {
        console.error('The runs of a PC could not be ended:', errMsg(error));
      });
      this.runsEnded = Promise.all([this.runsEnded, ended]);
    }
  }
  private dial(to: { id: string; name: string }, join?: string) {
    const { privateKey, publicKey: key } = this.store.identity;
    const hello = async (proof: string): Promise<wire.LinkHello> => ({
      type: 'hello',
      key,
      name: this.name,
      signature: await signIdentity(privateKey, proof),
      startId: this.desk.startId,
      join,
    });
    const { relayUrl, stopping } = this;
    return dialPc({ relayUrl, to, signal: stopping.signal, hello });
  }
}
