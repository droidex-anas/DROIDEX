import * as wire from '@droidex/protocol/wire';
import { randomNonce, signIdentity } from '../../../packages/remote/src/index.js';
import { dialPc, IncomingLinks, Refused, Unreachable, type ProvenCaller } from './dialPc.js';
import * as calls from './linkCalls.js';
import { LinkStore, type LinkStorage } from './linkStore.js';
import { linkBudget, PipeClosed, type PcLink } from './pcLink.js';
import { PcList, type ListedPc } from './pcList.js';

const COME_BACK_MS = 60_000;
const HELD_MS = 5_000;
const RETRY_MS = 500;
const TELL_MS = 10_000;
const JOIN_MS = 10 * 60_000;
const ASK_FIRST_MS = 500;
const ASK_MAX_MS = 60_000;
const MAX_LINKS_PER_PC = 4;

const refusal = (reason: string, notListed = false): wire.LinkRefused => ({
  type: 'refused',
  reason,
  ...(notListed ? { notListed: true } : {}),
});

export function readJoinLink(text: string): { id: string; secret: string } {
  const [prefix, id, secret, ...rest] = text.trim().split('.');
  if (
    prefix !== 'droidex' ||
    !wire.pcIdSchema.safeParse(id).success ||
    !wire.joinSecretSchema.safeParse(secret).success ||
    rest.length > 0
  )
    throw new Error('This is not a join link. Copy the whole link from your computer.');
  return { id, secret };
}
interface Asking {
  pc: Pick<wire.LinkHello, 'key' | 'name'>;
  allowed: Promise<boolean>;
  decide: (allowed: boolean | Promise<boolean>) => void;
}
interface AskState {
  need: number;
  running: boolean;
  attempt: number;
  timer?: ReturnType<typeof setTimeout>;
  waiters: ((confirmed: boolean) => void)[];
}

export class MyPcs {
  readonly list: PcList;
  private readonly desk: calls.CallDesk;
  private readonly incoming: IncomingLinks;
  private readonly budget = linkBudget();
  private readonly links = new Set<PcLink>();
  private readonly pendingCloses = new Set<Promise<void>>();
  private readonly dialling = new Map<string, Promise<PcLink>>();
  private readonly joinSecrets = new Map<string, { kind: wire.PcKind; until: number }>();
  private readonly asking = new Map<string, Asking>();
  private readonly stopping = new AbortController();
  private nextPageSeq = 0;
  private readonly pageSeq = new Map<string, number>();
  private readonly pageDone = new Map<string, Promise<void>>();
  private readonly askStates = new Map<string, AskState>();
  private pagesReady: Promise<void> = Promise.resolve();
  private releaseInitialGate?: () => void;
  private lastPcs: readonly ListedPc[];
  private lastChildren: Set<string>;
  private constructor(
    private readonly relayUrl: string,
    readonly name: string,
    private readonly store: LinkStore,
  ) {
    this.list = new PcList(store, this.dropUnlisted.bind(this));
    this.lastPcs = this.list.pcs;
    this.lastChildren = new Set(store.state.children.map((c) => c.id));
    this.desk = new calls.CallDesk(this.list, name, (callerId) => this.fetchPage(callerId));
    if (this.list.ownComputers.length > 0) {
      this.pagesReady = new Promise<void>((resolve) => {
        this.releaseInitialGate = resolve;
      });
    }
    this.incoming = new IncomingLinks(store, {
      relayUrl,
      budget: this.budget,
      admit: (caller) => this.admit(caller),
      onConnected: this.onConnected.bind(this),
    });
  }
  static async open({ relayUrl, name }: { relayUrl: string; name: string }, storage: LinkStorage) {
    const pcs = new MyPcs(relayUrl, wire.pcNameSchema.parse(name), await LinkStore.open(storage));
    if (pcs.list.ownEntries.length > 0) pcs.incoming.relay.start();
    return pcs;
  }
  get kind(): wire.PcKind {
    return this.store.state.kind;
  }
  get isRemoved(): boolean {
    return this.list.isRemoved;
  }
  get waiting(): { id: string; name: string }[] {
    return [...this.asking].map(([id, { pc }]) => ({ id, name: pc.name }));
  }
  hasLink(pcId: string): boolean {
    return this.linksFor(pcId).length > 0;
  }
  stop(): void {
    this.stopping.abort();
    for (const asking of this.asking.values()) asking.decide(false);
    this.clearAllAsks();
    this.desk.stopAll();
    this.releaseGate();
    this.closeAll();
  }
  async leave(): Promise<void> {
    for (const asking of this.asking.values()) asking.decide(false);
    this.joinSecrets.clear();
    this.clearAllAsks();
    this.pageSeq.clear();
    this.pageDone.clear();
    await this.store.startOver();
    this.lastPcs = [];
    this.lastChildren = new Set();
    this.desk.stopAll();
    this.releaseGate();
    this.pagesReady = Promise.resolve();
    this.closeAll();
    this.list.onChange();
  }
  async invite(kind: wire.PcKind): Promise<{ link: string; note: string | null }> {
    if (this.kind !== 'computer')
      throw new Error(`${this.name} is a worker. Make the link on a computer.`);
    await this.incoming.goOnline();
    for (const [old, { until }] of this.joinSecrets)
      if (until <= Date.now()) this.joinSecrets.delete(old);
    const secret = randomNonce();
    this.joinSecrets.set(secret, { kind, until: Date.now() + JOIN_MS });
    const { parent } = this.list;
    const note = parent
      ? `PCs you added on ${parent.name} won't see this one. To have them all see each other, add it on ${parent.name}.`
      : null;
    return { link: `droidex.${this.store.identity.id}.${secret}`, note };
  }
  async join(joinLink: string, onWaiting?: () => void) {
    const { id, secret } = readJoinLink(joinLink);
    if (id === this.store.identity.id)
      throw new Error('This link was made on this PC. Use it on the one you want to add.');
    if (this.list.parent)
      throw new Error(
        `${this.name} is already linked to ${this.list.parent.name}. Remove it or leave first.`,
      );
    if (this.list.isChild(id)) throw new Error('This PC can’t join one of its own linked PCs.');
    const ownId = this.store.identity.id;
    await this.incoming.goOnline();
    const { pipe, key, welcome } = await this.comeBack(
      () => this.dial({ id, name: 'The other computer' }, secret, onWaiting),
      'The other computer can’t be reached any more. Make a new link there and try again.',
    );
    const { name, kind, startId } = welcome;
    try {
      await this.list.joinAs(ownId, kind, { key, name });
    } catch (error) {
      pipe.close();
      throw error;
    }
    this.openLink(id, startId, pipe);
    if (this.kind === 'computer') void this.tellOwn(id);
    return { name, kind };
  }
  async allow(id: string): Promise<string[]> {
    const asking = this.asking.get(id);
    if (!asking) throw new Error('This computer is no longer waiting. Make a new link for it.');
    const added = this.list.add({ ...asking.pc, kind: 'computer' });
    asking.decide(
      added.then(
        () => true,
        () => false,
      ),
    );
    await added;
    return this.tellOwn(id);
  }
  async remove(id: string): Promise<{ untold: string[]; linkedThere: string[] }> {
    const asking = this.asking.get(id);
    if (asking) {
      asking.decide(false);
      return { untold: [], linkedThere: [] };
    }
    const linkedThere = await this.list.remove(id);
    await this.flushCloses();
    const untold = this.kind === 'computer' ? await this.tellOwn() : [];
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
    const refresh = this.refreshOwnPages();
    this.pagesReady = refresh;
    const release = this.releaseInitialGate;
    if (release) {
      this.releaseInitialGate = undefined;
      void refresh.finally(release);
    }
    if (this.kind === 'computer') {
      for (const pcId of [...this.askStates.keys()]) void this.askAgain(pcId);
    }
  }
  private async refreshOwnPages(): Promise<void> {
    await Promise.allSettled(this.list.ownComputers.map((pc) => this.fetchPage(pc.id)));
  }
  private releaseGate(): void {
    const release = this.releaseInitialGate;
    this.releaseInitialGate = undefined;
    release?.();
  }
  private closeAll(): void {
    this.incoming.relay.stop();
    for (const link of this.links) link.close();
    this.links.clear();
  }
  private linksFor(pcId: string): PcLink[] {
    for (const link of this.links) if (link.closed) this.links.delete(link);
    return [...this.links].filter((link) => link.pcId === pcId);
  }
  private async comeBack<T>(step: () => Promise<T>, gaveUp: string): Promise<T> {
    let lostAt: number | null = null;
    for (;;) {
      const startedAt = Date.now();
      try {
        return await step();
      } catch (error) {
        const now = Date.now();
        if (error instanceof PipeClosed) {
          if (lostAt === null || now - startedAt > HELD_MS) lostAt = now;
        } else if (lostAt === null || !(error instanceof Unreachable)) throw error;
        if (this.stopping.signal.aborted || now - lostAt > COME_BACK_MS) throw new Error(gaveUp);
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }
  private async admit({ id, hello, pipe, letThrough }: ProvenCaller): Promise<void> {
    const send = (greeting: wire.LinkGreeting) => {
      letThrough();
      pipe.send(greeting);
    };
    let addedWorker = false;
    try {
      if (hello.join) {
        addedWorker = await this.admitJoin(id, hello, send);
      } else {
        if (!this.list.isOwn(id)) await this.pagesReady;
        if (!this.list.get(id))
          throw new Refused('This PC is not on the list. Join with a new link.', true);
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
    send({ type: 'welcome', name: this.name, kind: pc.kind, startId: this.desk.startId });
    this.openLink(id, hello.startId, pipe);
    if (addedWorker) void this.tellOwn(id);
  }
  private async admitJoin(
    id: string,
    hello: wire.LinkHello,
    send: (greeting: wire.LinkGreeting) => void,
  ): Promise<boolean> {
    if (this.list.isParent(id))
      throw new Refused('This computer is already the parent of this PC.');
    if (this.list.isChild(id)) return false;
    const asking = await this.checkJoin(id, hello);
    if (!asking) return true;
    send({ type: 'waiting' });
    if (!(await asking.allowed)) throw new Refused('This computer did not allow the join request.');
    return false;
  }
  private async checkJoin(id: string, { join, key, name }: wire.LinkHello): Promise<Asking | null> {
    const existing = this.asking.get(id);
    if (existing) return existing;
    const link = join ? this.joinSecrets.get(join) : undefined;
    if (join) this.joinSecrets.delete(join);
    if (!link || link.until <= Date.now())
      throw new Refused('This link was already used or is older than ten minutes. Make a new one.');
    if (link.kind === 'worker') {
      try {
        await this.list.add({ key, name, kind: 'worker' });
      } catch (error) {
        throw new Refused(error instanceof Error ? error.message : 'This PC could not join.');
      }
      return null;
    }
    let decide: Asking['decide'] = () => undefined;
    const allowed = new Promise<boolean>((resolve) => {
      decide = (answer) => {
        clearTimeout(timer);
        this.asking.delete(id);
        resolve(answer);
      };
      const timer = setTimeout(decide, JOIN_MS, false).unref();
    });
    const asking = { pc: { key, name }, allowed, decide };
    this.asking.set(id, asking);
    return asking;
  }
  private linkTo(pcId: string): Promise<PcLink> {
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
        return this.openLink(pcId, welcome.startId, pipe);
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
  private openLink(pcId: string, startId: string, pipe: PcLink): PcLink {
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
        return this.desk.answer(pcId, call);
      },
      refused: ({ notListed }) => {
        if (notListed && this.list.isParent(pcId))
          void this.handleThrownOut(pcId).catch(() => undefined);
      },
    });
    this.links.add(pipe);
    if (this.kind === 'computer' && this.list.isOwn(pcId))
      setImmediate(() => {
        if (!this.askStates.get(pcId)?.running) void this.askAgain(pcId);
      });
    return pipe;
  }
  private async callList(pcId: string, method: 'list.page' | 'list.refresh') {
    const link = await this.linkTo(pcId);
    const deadline = setTimeout(link.close.bind(link), TELL_MS);
    const raw = await link
      .call({ id: crypto.randomUUID(), method, input: null, startId: link.startId, age: 0 })
      .finally(() => {
        clearTimeout(deadline);
      });
    return { link, raw };
  }
  private fetchPage(pcId: string): Promise<void> {
    const seq = ++this.nextPageSeq;
    this.pageSeq.set(pcId, seq);
    const run = (async () => {
      const { link, raw } = await this.callList(pcId, 'list.page');
      const parsed = wire.pageSchema.safeParse(raw);
      if (!parsed.success) {
        link.close();
        throw new Error('The other PC sent a page this one did not understand.');
      }
      const saved = await this.list.savePage(
        pcId,
        parsed.data,
        () => this.pageSeq.get(pcId) === seq,
      );
      if (!saved && this.pageSeq.get(pcId) !== seq) {
        await this.pageDone.get(pcId);
        return;
      }
      await this.flushCloses();
    })();
    this.pageDone.set(pcId, run);
    return run;
  }
  private async handleThrownOut(parentId: string): Promise<void> {
    if (!(await this.list.thrownOut(parentId))) return;
    await this.flushCloses();
    if (this.kind === 'computer') void this.tellOwn();
  }
  private askAgain(pcId: string): Promise<boolean> {
    if (this.kind !== 'computer' || !this.list.isOwn(pcId) || this.stopping.signal.aborted)
      return Promise.resolve(true);
    let state = this.askStates.get(pcId);
    if (!state) {
      state = { need: 0, running: false, attempt: 0, waiters: [] };
      this.askStates.set(pcId, state);
    }
    state.need++;
    state.attempt = 0;
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = undefined;
    }
    const first = new Promise<boolean>((resolve) => {
      state.waiters.push(resolve);
    });
    if (!state.running) void this.runAsk(pcId, state);
    return first;
  }
  private async runAsk(pcId: string, state: AskState): Promise<void> {
    const alive = () =>
      !this.stopping.signal.aborted && this.list.isOwn(pcId) && this.askStates.get(pcId) === state;
    state.running = true;
    try {
      while (alive()) {
        const target = state.need;
        const ok = await this.sendRefresh(pcId);
        if (!alive()) return;
        if (ok && state.need === target) {
          this.clearAsk(pcId);
          return;
        }
        if (ok || state.need !== target) {
          state.attempt = 0;
          continue;
        }
        this.settleAsk(state, false);
        const delay = Math.min(ASK_FIRST_MS * 2 ** state.attempt, ASK_MAX_MS);
        state.attempt++;
        state.timer = setTimeout(() => {
          state.timer = undefined;
          if (!state.running) void this.runAsk(pcId, state);
        }, delay).unref();
        return;
      }
      if (this.askStates.get(pcId) === state) this.clearAsk(pcId);
    } finally {
      state.running = false;
    }
  }
  private async sendRefresh(pcId: string): Promise<boolean> {
    try {
      await this.callList(pcId, 'list.refresh');
      return true;
    } catch {
      return false;
    }
  }
  private settleAsk(state: AskState, confirmed: boolean): void {
    const waiters = state.waiters.splice(0);
    for (const resolve of waiters) resolve(confirmed);
  }
  private clearAsk(pcId: string): void {
    const state = this.askStates.get(pcId);
    if (!state) return;
    if (state.timer) clearTimeout(state.timer);
    this.settleAsk(state, true);
    this.askStates.delete(pcId);
  }
  private clearAllAsks(): void {
    for (const pcId of [...this.askStates.keys()]) this.clearAsk(pcId);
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
    const currentPcs = this.list.pcs;
    const currentIds = new Set(currentPcs.map((pc) => pc.id));
    const dropped = this.lastPcs.filter((pc) => !currentIds.has(pc.id));
    const droppedChildren = new Set([...this.lastChildren].filter((id) => !this.list.isChild(id)));
    this.lastPcs = currentPcs;
    this.lastChildren = new Set(this.store.state.children.map((c) => c.id));
    for (const id of new Set([...dropped.map((pc) => pc.id), ...droppedChildren])) {
      this.desk.stopPc(id);
      this.clearAsk(id);
      this.pageSeq.delete(id);
      this.pageDone.delete(id);
    }
    for (const link of [...this.links]) {
      if (link.closed) {
        this.links.delete(link);
        continue;
      }
      if (currentIds.has(link.pcId) && !droppedChildren.has(link.pcId)) continue;
      this.links.delete(link);
      if (droppedChildren.has(link.pcId)) {
        const done = link
          .closeWith(refusal('This PC is no longer on the list.', true))
          .catch(() => undefined)
          .finally(() => {
            this.pendingCloses.delete(done);
          });
        this.pendingCloses.add(done);
      } else {
        link.close();
      }
    }
  }
  private async flushCloses(): Promise<void> {
    if (this.pendingCloses.size > 0) await Promise.all([...this.pendingCloses]);
  }
  private dial(to: { id: string; name: string }, join?: string, onWaiting?: () => void) {
    const { privateKey, publicKey: key } = this.store.identity;
    const hello = async (proof: string): Promise<wire.LinkHello> => ({
      type: 'hello',
      key,
      name: this.name,
      signature: await signIdentity(privateKey, proof),
      startId: this.desk.startId,
      join,
    });
    const { relayUrl, budget, stopping } = this;
    return dialPc({ relayUrl, to, budget, signal: stopping.signal, hello, onWaiting });
  }
}
