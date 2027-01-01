import { pcNameSchema } from '@droidex/protocol/wire';
import type { LinkGreeting, PcKind, RemovedPc } from '@droidex/protocol/wire';
import { signIdentity } from '../../../packages/remote/src/index.js';
import { errMsg } from '../errors.js';
import type { RunHost } from '../runs/runHost.js';
import { dialPc, Unreachable } from './dialPc.js';
import { IncomingLinks, type ProvenCaller } from './incomingLinks.js';
import { JoinLinks, readJoinLink, Refused } from './joinLink.js';
import {
  CallDesk,
  LINK_CALLS,
  type LinkInput,
  type LinkMethod,
  type LinkOutput,
} from './linkCalls.js';
import type { LinkedUser } from './linkedUser.js';
import { LinkStore, type LinkStorage } from './linkStore.js';
import { PcLink } from './pcLink.js';
import { PcList, type ListedPc } from './pcList.js';
import { LinkBudget, PipeClosed, type SealedPipe } from './sealedPipe.js';

// How long a call or a join goes on trying after the line was lost. A line that
// held for a while starts this time again.
const COME_BACK_MS = 60_000;
const HELD_MS = 5_000;
const RETRY_MS = 500;
const TELL_MS = 10_000;

interface Options {
  relayUrl: string;
  name: string;
  /** What this PC does when another one asks it to run something. */
  runs?: RunHost;
  user?: Pick<LinkedUser, 'sync'>;
  /** The list, who waits for Allow or an open link changed. */
  onChange?: () => void;
}

/** This PC and its links to the user's other PCs. */
export class MyPcs {
  readonly list: PcList;
  private readonly joinLinks: JoinLinks;
  private readonly desk: CallDesk;
  private readonly incoming: IncomingLinks;
  private readonly budget = new LinkBudget();
  private readonly links = new Set<PcLink>();
  private readonly dialling = new Map<string, Promise<PcLink>>();
  private readonly stopping = new AbortController();
  private mayRun: string[];

  private constructor(
    private readonly relayUrl: string,
    readonly name: string,
    private readonly store: LinkStore,
    private readonly onChange: () => void,
    private readonly runs: RunHost | undefined,
    user: Options['user'],
  ) {
    this.list = new PcList(store);
    this.list.onChange = () => {
      this.dropUnlisted();
      this.endRefusedRuns();
      this.onChange();
    };
    this.mayRun = this.whoMayRun();
    this.joinLinks = new JoinLinks(this.list, name);
    this.desk = new CallDesk(
      { user, list: this.list, runs: runs?.handlers, stopped: this.stopping.signal },
      name,
    );
    this.incoming = new IncomingLinks(store, {
      relayUrl,
      budget: this.budget,
      admit: (caller) => this.admit(caller),
      // Whichever of two PCs comes back last finds the other, so nobody misses a change.
      onConnected: () => void this.reach(this.list.pcs),
    });
  }

  static async open(
    { relayUrl, name, runs, user, onChange = () => undefined }: Options,
    storage: LinkStorage,
  ): Promise<MyPcs> {
    const store = await LinkStore.open(storage);
    const pcs = new MyPcs(relayUrl, pcNameSchema.parse(name), store, onChange, runs, user);
    // A PC without links needs no line to the relay.
    if (pcs.list.pcs.length > 0) pcs.incoming.start();
    return pcs;
  }

  get kind(): PcKind {
    return this.store.state.kind;
  }
  /** Another computer took this PC off the list. Its key can't link again. */
  get isRemoved(): boolean {
    return this.list.removal(this.store.identity.id) !== undefined;
  }
  hasLink(pcId: string): boolean {
    return [...this.links].some((link) => link.pcId === pcId && !link.closed);
  }
  /** Computers that used a link and wait for Allow here. */
  get waiting(): { id: string; name: string }[] {
    return this.joinLinks.waiting;
  }

  stop(): void {
    this.stopping.abort();
    this.incoming.stop();
    for (const link of this.links) link.close();
  }

  /** Makes a link that lets one PC join within ten minutes. */
  async invite(kind: PcKind): Promise<string> {
    if (this.kind !== 'computer')
      throw new Error(`${this.name} is a worker. Make the link on a computer.`);
    await this.incoming.goOnline();
    return this.joinLinks.create(this.store.identity.id, kind);
  }

  /** Joins the PC that made the link. A computer waits here until it is allowed there. */
  async join(joinLink: string, onWaiting?: () => void): Promise<{ name: string; kind: PcKind }> {
    const { id, secret } = readJoinLink(joinLink);
    if (id === this.store.identity.id)
      throw new Error('This link was made on this PC. Use it on the one you want to add.');
    if (this.list.removal(this.store.identity.id)) await this.leave();
    if (this.list.pcs.length > 0)
      throw new Error(`${this.name} is already linked. Let it leave its list first.`);
    const ownId = this.store.identity.id;
    await this.incoming.goOnline();
    const { pipe, key, welcome } = await this.comeBack(
      () => this.dial({ id, name: 'The other computer' }, secret, onWaiting),
      'The other computer can’t be reached any more. Make a new link there and try again.',
    );
    const { name, kind } = welcome;
    try {
      await this.list.joinAs(ownId, kind, { key, name });
    } catch (error) {
      pipe.close();
      throw error;
    }
    this.openLink(id, welcome.startId, pipe);
    return { name, kind };
  }

  /** Forgets every PC. The others still list this one until someone removes it there. */
  async leave(): Promise<void> {
    await this.store.startOver();
    this.incoming.stop();
    for (const link of this.links) link.close();
  }

  /** Lets a waiting computer in. Returns the PCs that could not be told yet. */
  async allow(id: string): Promise<string[]> {
    await this.joinLinks.allow(id);
    return this.tellAllBut(id);
  }

  /**
   * Removes a PC, or turns away one that waits. `kept` were added by the removed
   * PC and stay, `untold` are off and learn of it when they next link.
   */
  async remove(id: string): Promise<{ kept: string[]; untold: string[] }> {
    if (this.joinLinks.turnAway(id) && !this.list.get(id)) return { kept: [], untold: [] };
    const kept = await this.list.remove(id);
    return { kept, untold: await this.reach(this.list.pcs) };
  }

  /** Asks another PC. The call runs there once, also when the line drops and it is sent again. */
  async call<M extends LinkMethod>(
    pcId: string,
    method: M,
    input: LinkInput<M>,
  ): Promise<LinkOutput<M>> {
    const id = crypto.randomUUID();
    const sentAt = Date.now();
    let link = await this.linkTo(pcId);
    const { startId } = link;
    const value = await this.comeBack(async () => {
      if (link.closed) link = await this.linkTo(pcId);
      return link.call({ id, method, input, startId, age: Math.max(0, Date.now() - sentAt) });
    }, 'The line to the other PC was lost and did not come back. It may still have done this, so check there before you ask again.');
    return LINK_CALLS[method].output.parse(value);
  }

  /** Repeats a step whose line was lost, until it works or the other PC stays away. */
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
    const send = (greeting: LinkGreeting) => {
      letThrough();
      pipe.send(greeting);
    };
    const isNew = !this.list.get(id);
    try {
      await this.joinLinks.admit(id, hello, () => {
        send({ type: 'waiting' });
        this.onChange();
      });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      this.onChange();
      await pipe.closeWith({ type: 'refused', reason: error.message, removal: error.removal });
      return;
    }
    const kind = this.list.get(id)?.kind;
    if (kind) send({ type: 'welcome', name: this.name, kind, startId: this.desk.startId });
    this.openLink(id, hello.startId, pipe);
    if (isNew && kind === 'worker') void this.tellAllBut(id);
  }

  private linkTo(pcId: string): Promise<PcLink> {
    const open = [...this.links].find((link) => link.pcId === pcId && !link.closed);
    if (open) return Promise.resolve(open);
    const dialling =
      this.dialling.get(pcId) ??
      this.dialListed(pcId).finally(() => {
        this.dialling.delete(pcId);
      });
    this.dialling.set(pcId, dialling);
    return dialling;
  }

  private async dialListed(pcId: string): Promise<PcLink> {
    const pc = this.list.get(pcId);
    if (!pc) throw new Error(`This PC is not on ${this.name}’s list.`);
    try {
      const { pipe, welcome } = await this.dial(pc);
      return this.openLink(pcId, welcome.startId, pipe);
    } catch (error) {
      if (error instanceof Refused && error.removal) await this.learnRemoval(error.removal);
      throw error;
    }
  }

  private openLink(pcId: string, startId: string, pipe: SealedPipe): PcLink {
    // The list may have changed while the two PCs greeted each other.
    if (this.stopping.signal.aborted || !this.list.get(pcId)) {
      pipe.close();
      throw new Error('This PC is no longer linked.');
    }
    for (const link of this.links) if (link.closed) this.links.delete(link);
    const link = new PcLink(pcId, startId, pipe, {
      answer: (call) => this.desk.answer(pcId, call),
      refused: ({ removal }) => {
        // If it can't be saved, the next refusal brings it again.
        if (removal) this.learnRemoval(removal).catch(() => undefined);
      },
    });
    this.links.add(link);
    this.onChange();
    // After the call this link was opened for, which would otherwise wait for the
    // tunnel's next packet. A list that does not arrive is sent with the next link.
    setImmediate(() => {
      this.tell(link).catch(() => undefined);
    });
    return link;
  }

  private learnRemoval(removal: RemovedPc): Promise<void> {
    return this.list.merge({ added: [], removed: [removal] });
  }

  /** Sends the list. Only a computer's list counts for others. */
  private async tell(link: PcLink): Promise<void> {
    const pc = this.list.get(link.pcId);
    if (!pc || this.kind !== 'computer') return;
    const input = this.list.signedListFor(pc.kind);
    const { startId } = link;
    // A PC that fell asleep keeps its line for a while, and nobody should wait for it.
    const deadline = setTimeout(() => {
      link.close();
    }, TELL_MS);
    try {
      await link.call({ id: crypto.randomUUID(), method: 'list.sync', input, startId, age: 0 });
    } finally {
      clearTimeout(deadline);
    }
  }

  private tellAllBut(id: string): Promise<string[]> {
    return this.reach(this.list.pcs.filter((pc) => pc.id !== id));
  }

  /** Tells each PC the list. Returns the names of those that did not answer. */
  private async reach(pcs: readonly ListedPc[]): Promise<string[]> {
    const missed = await Promise.all(
      pcs.map(({ id, name }) =>
        this.linkTo(id)
          .then((link) => this.tell(link))
          .then(
            () => [],
            () => [name],
          ),
      ),
    );
    return missed.flat();
  }

  private dropUnlisted(): void {
    for (const link of this.links) {
      if (link.closed || this.list.get(link.pcId)) continue;
      const removal = this.list.removal(link.pcId);
      const reason = `This PC is no longer on ${this.name}’s list.`;
      void link.refuse({ type: 'refused', reason, removal });
    }
  }

  /** Ends what a PC still runs here when it was removed or may no longer control this one. */
  private endRefusedRuns(): void {
    const before = this.mayRun;
    this.mayRun = this.whoMayRun();
    for (const id of before)
      if (!this.mayRun.includes(id))
        this.runs?.endRunsOf(id).catch((error: unknown) => {
          console.error('The runs of a PC could not be ended:', errMsg(error));
        });
  }

  private whoMayRun(): string[] {
    return this.list.pcs.map(({ id }) => id).filter((id) => this.list.mayControl(id));
  }

  private dial(
    to: { id: string; name: string },
    join?: string,
    onWaiting?: () => void,
  ): ReturnType<typeof dialPc> {
    const { privateKey, publicKey: key } = this.store.identity;
    const { name, relayUrl, budget } = this;
    return dialPc({
      relayUrl,
      to,
      budget,
      signal: this.stopping.signal,
      hello: async (proof) => {
        const signature = await signIdentity(privateKey, proof);
        return { type: 'hello', key, name, signature, startId: this.desk.startId, join };
      },
      onWaiting,
    });
  }
}
