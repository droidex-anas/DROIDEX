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
const MAX_LINKS_PER_PC = 4;

const refusal = (reason: string, isRemoved = false): wire.LinkRefused => ({
  type: 'refused',
  reason,
  ...(isRemoved ? { isRemoved: true } : {}),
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

export class MyPcs {
  readonly list: PcList;
  private readonly desk: calls.CallDesk;
  private readonly incoming: IncomingLinks;
  private readonly budget = linkBudget();
  private readonly links = new Set<PcLink>();
  private readonly dialling = new Map<string, Promise<PcLink>>();
  private readonly joinSecrets = new Map<string, { kind: wire.PcKind; until: number }>();
  private readonly asking = new Map<string, Asking>();
  private readonly stopping = new AbortController();
  private lastPcs: readonly ListedPc[];
  private constructor(
    private readonly relayUrl: string,
    readonly name: string,
    private readonly store: LinkStore,
  ) {
    this.list = new PcList(store);
    this.lastPcs = this.list.pcs;
    this.list.onChange = this.dropUnlisted.bind(this);
    this.desk = new calls.CallDesk(this.list, name);
    this.incoming = new IncomingLinks(store, {
      relayUrl,
      budget: this.budget,
      admit: (caller) => this.admit(caller),
      onConnected: () => void this.reach(this.list.pcs),
    });
  }
  static async open({ relayUrl, name }: { relayUrl: string; name: string }, storage: LinkStorage) {
    const pcs = new MyPcs(relayUrl, wire.pcNameSchema.parse(name), await LinkStore.open(storage));
    if (pcs.list.pcs.length > 0) pcs.incoming.relay.start();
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
    this.closeAll();
  }
  async leave(): Promise<void> {
    await this.store.startOver();
    this.lastPcs = [];
    this.desk.forgetAll();
    this.closeAll();
  }
  async invite(kind: wire.PcKind): Promise<string> {
    if (this.kind !== 'computer')
      throw new Error(`${this.name} is a worker. Make the link on a computer.`);
    if (this.isRemoved) throw new Error('This PC was removed. Let it leave its list first.');
    await this.incoming.goOnline();
    for (const [old, { until }] of this.joinSecrets)
      if (until <= Date.now()) this.joinSecrets.delete(old);
    const secret = randomNonce();
    this.joinSecrets.set(secret, { kind, until: Date.now() + JOIN_MS });
    return `droidex.${this.store.identity.id}.${secret}`;
  }
  async join(joinLink: string, onWaiting?: () => void) {
    const { id, secret } = readJoinLink(joinLink);
    if (id === this.store.identity.id)
      throw new Error('This link was made on this PC. Use it on the one you want to add.');
    if (this.isRemoved) await this.leave();
    if (this.list.pcs.length > 0)
      throw new Error(`${this.name} is already linked. Let it leave its list first.`);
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
    return this.reach(this.list.pcs, id);
  }
  async remove(id: string): Promise<{ kept: string[]; untold: string[] }> {
    const asking = this.asking.get(id);
    asking?.decide(false);
    if (asking && !this.list.get(id)) return { kept: [], untold: [] };
    const kept = await this.list.remove(id);
    return { kept, untold: await this.reach(this.list.pcs) };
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
  private closeAll(): void {
    this.incoming.relay.stop();
    for (const link of this.links) link.close();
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
    const isNew = !this.list.get(id);
    try {
      const asking = isNew ? await this.checkJoin(id, hello) : null;
      if (asking) {
        send({ type: 'waiting' });
        if (!(await asking.allowed))
          throw new Refused('This computer did not allow the join request.');
      }
      if (this.linksFor(id).length >= MAX_LINKS_PER_PC)
        throw new Refused('Too many open lines from this PC.');
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      await pipe.closeWith(refusal(error.message, error.isRemoved));
      return;
    }
    const kind = this.list.get(id)?.kind;
    if (!kind) {
      pipe.close();
      return;
    }
    send({ type: 'welcome', name: this.name, kind, startId: this.desk.startId });
    this.openLink(id, hello.startId, pipe);
    if (isNew && kind === 'worker') void this.reach(this.list.pcs, id);
  }
  private async checkJoin(id: string, { join, key, name }: wire.LinkHello): Promise<Asking | null> {
    if (this.list.isRemovedPc(id))
      throw new Refused(
        'This PC was removed from the list. To link it again, make a new link on a computer and join with it.',
        true,
      );
    const existing = this.asking.get(id);
    if (existing) return existing;
    if (!join)
      throw new Refused(
        'This PC is not on the list. If you just added it, try again in a moment. Otherwise join with a new link.',
      );
    const link = this.joinSecrets.get(join);
    this.joinSecrets.delete(join);
    if (!link || link.until <= Date.now())
      throw new Refused('This link was already used or is older than ten minutes. Make a new one.');
    if (link.kind === 'worker') {
      await this.list.add({ key, name, kind: 'worker' });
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
    const open = this.linksFor(pcId).at(0);
    if (open) return Promise.resolve(open);
    const active = this.dialling.get(pcId);
    if (active) return active;
    const promise = (async () => {
      const pc = this.list.get(pcId);
      if (!pc)
        throw new Error(
          this.isRemoved
            ? 'This PC was removed from the list.'
            : `This PC is not on ${this.name}’s list.`,
        );
      try {
        const { pipe, welcome } = await this.dial(pc);
        return this.openLink(pcId, welcome.startId, pipe);
      } catch (error) {
        if (error instanceof Refused && error.isRemoved && this.list.get(pcId)?.kind === 'computer')
          await this.list.markRemoved();
        throw error;
      }
    })().finally(() => {
      this.dialling.delete(pcId);
    });
    this.dialling.set(pcId, promise);
    return promise;
  }
  private openLink(pcId: string, startId: string, pipe: PcLink): PcLink {
    if (
      this.stopping.signal.aborted ||
      !this.list.get(pcId) ||
      this.linksFor(pcId).length >= MAX_LINKS_PER_PC
    ) {
      pipe.close();
      throw new Error('This PC is no longer linked.');
    }
    pipe.attach(pcId, startId, {
      answer: (call) => this.desk.answer(pcId, call),
      refused: ({ isRemoved }) => {
        if (isRemoved && this.list.get(pcId)?.kind === 'computer')
          void this.list.markRemoved().catch(() => undefined);
      },
    });
    this.links.add(pipe);
    setImmediate(() => void this.tell(pipe).catch(() => undefined));
    return pipe;
  }
  private async tell(link: PcLink): Promise<void> {
    if (this.kind !== 'computer') return;
    for (let round = 0; round < 2; round++) {
      const pc = this.list.get(link.pcId);
      if (!pc || link.closed) return;
      const input = this.list.listFor(pc.kind);
      const { startId } = link;
      const deadline = setTimeout(link.close.bind(link), TELL_MS);
      const raw = await link
        .call({ id: crypto.randomUUID(), method: 'list.sync', input, startId, age: 0 })
        .finally(() => {
          clearTimeout(deadline);
        });
      if (pc.kind !== 'computer') return;
      const answer = wire.syncListSchema.safeParse(raw);
      if (!answer.success) {
        link.close();
        return;
      }
      if (!(await this.list.takeSyncAnswer(pc.id, answer.data, input))) return;
    }
  }
  private async reach(pcs: readonly ListedPc[], skip?: string): Promise<string[]> {
    const untold: string[] = [];
    await Promise.all(
      pcs
        .filter((pc) => pc.id !== skip)
        .map(({ id, name }) =>
          this.linkTo(id)
            .then((link) => this.tell(link))
            .catch(() => void untold.push(name)),
        ),
    );
    return untold;
  }
  private dropUnlisted(): void {
    const dropped = this.lastPcs.filter((pc) => !this.list.get(pc.id));
    this.lastPcs = this.list.pcs;
    if (this.list.isRemoved) this.desk.forgetAll();
    else for (const pc of dropped) this.desk.forget(pc.id);
    const told = new Set<string>();
    const say = (removed: boolean) =>
      refusal(
        removed ? 'This PC was removed from the list.' : 'This PC is no longer on the list.',
        removed,
      );
    for (const link of this.links) {
      if (link.closed || this.list.get(link.pcId)) continue;
      told.add(link.pcId);
      void link.closeWith(say(this.list.isRemovedPc(link.pcId)));
    }
    if (this.kind !== 'computer' || this.list.isRemoved || this.stopping.signal.aborted) return;
    for (const pc of dropped)
      if (this.list.isRemovedPc(pc.id) && !told.has(pc.id))
        void this.dial(pc)
          .then(({ pipe }) => pipe.closeWith(say(true)))
          .catch(() => undefined);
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
