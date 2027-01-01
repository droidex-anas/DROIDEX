import { EventEmitter, once } from 'node:events';
import { pcNameSchema } from '@droidex/protocol/wire';
import type { LinkGreeting, LinkHello, PcKind, RemovedPc } from '@droidex/protocol/wire';
import { signIdentity } from '../../../packages/remote/src/index.js';
import { claimHandle, RelayConnection } from '../remote/relayConnection.js';
import { dialPc, noRelay, Unreachable } from './dialPc.js';
import { IncomingLinks, type ProvenCaller } from './incomingLinks.js';
import { JoinLinks, readJoinLink, Refused } from './joinLink.js';
import {
  CallDesk,
  LINK_CALLS,
  type LinkInput,
  type LinkMethod,
  type LinkOutput,
} from './linkCalls.js';
import { LinkStore, type LinkStorage } from './linkStore.js';
import { pcAddress } from './pcAddress.js';
import { PcLink } from './pcLink.js';
import { PcList, type ListedPc } from './pcList.js';
import { LinkBudget, PipeClosed, type SealedPipe } from './sealedPipe.js';

const CONNECT_MS = 10_000;
// How long a call or a join goes on trying after the line was lost.
const COME_BACK_MS = 60_000;
const RETRY_MS = 500;

/** This PC and its links to the user's other PCs. */
export class MyPcs {
  readonly list: PcList;
  private readonly joinLinks: JoinLinks;
  private readonly desk: CallDesk;
  private readonly budget = new LinkBudget();
  private readonly links = new Set<PcLink>();
  private readonly dialling = new Map<string, Promise<PcLink>>();
  private readonly incoming: IncomingLinks;
  private readonly relay: RelayConnection;
  private readonly events = new EventEmitter();
  private connected = false;
  private readonly stopping = new AbortController();

  private constructor(
    private readonly relayUrl: string,
    readonly name: string,
    private readonly store: LinkStore,
  ) {
    this.list = new PcList(store);
    this.list.onChange = () => {
      this.dropUnlisted();
    };
    this.joinLinks = new JoinLinks(this.list, name);
    this.desk = new CallDesk(this.list, name);
    const self = () => ({ identity: store.identity, address: pcAddress(store.id) });
    this.incoming = new IncomingLinks({
      self,
      send: (message) => {
        this.relay.send(message);
      },
      budget: this.budget,
      admit: (caller) => this.admit(caller),
    });
    this.relay = new RelayConnection(
      () => ({ origin: relayUrl, handle: self().address, identity: store.identity }),
      {
        status: (status) => {
          this.connected = status === 'connected';
          if (!this.connected) return;
          this.events.emit('connected');
          // Whichever of two PCs comes back last finds the other, so nobody misses a change.
          void this.reach(this.list.pcs);
        },
        open: (peerId, isCurrent) => this.incoming.open(peerId, isCurrent),
        payload: (peerId, payload) => {
          this.incoming.receive(peerId, payload);
        },
        close: (peerId) => {
          this.incoming.gone(peerId);
        },
        disconnected: () => {
          this.incoming.allGone();
        },
      },
    );
  }

  static async open(options: LinkStorage & { relayUrl: string; name: string }): Promise<MyPcs> {
    const name = pcNameSchema.parse(options.name);
    const pcs = new MyPcs(options.relayUrl, name, await LinkStore.open(options));
    // A PC without links needs no line to the relay.
    if (pcs.list.pcs.length > 0) pcs.relay.start();
    return pcs;
  }

  get kind(): PcKind {
    return this.store.state.kind;
  }
  /** Computers that used a link and wait for Allow here. */
  get waiting(): { id: string; name: string }[] {
    return this.joinLinks.waiting;
  }

  stop(): void {
    this.stopping.abort();
    this.relay.stop();
    for (const link of this.links) link.close();
  }

  /** Makes a link that lets one PC join within ten minutes. */
  async invite(kind: PcKind): Promise<string> {
    this.requireComputer('add PCs');
    await this.goOnline();
    return this.joinLinks.create(this.store.id, kind);
  }

  /** Joins the PC that made the link. A computer waits here until it is allowed there. */
  async join(joinLink: string, onWaiting?: () => void): Promise<{ name: string; kind: PcKind }> {
    const { id, secret } = readJoinLink(joinLink);
    if (id === this.store.id)
      throw new Error('This link was made on this PC. Use it on the one you want to add.');
    if (this.list.pcs.length > 0) {
      if (!this.list.removal(this.store.id))
        throw new Error(
          `${this.name} is already linked. Remove it on another computer first, then join again.`,
        );
      await this.store.startOver();
      this.relay.stop();
    }
    await this.goOnline();
    const to = { id, name: 'The other computer' };
    const { pipe, key, welcome } = await this.comeBack(
      () => this.dial(to, secret, onWaiting),
      'The other computer can’t be reached any more. Make a new link there and try again.',
    );
    await this.list.joinAs(welcome.kind, { key, name: welcome.name });
    const inviter = this.list.get(id);
    if (inviter) this.openLink(inviter, welcome.startId, pipe, false);
    return { name: welcome.name, kind: welcome.kind };
  }

  /** Lets a waiting computer in. Returns the PCs that could not be told yet. */
  async allow(id: string): Promise<string[]> {
    await this.joinLinks.allow(id);
    return this.tellOthers(id);
  }

  /**
   * Removes a PC, or turns away one that waits. `kept` were added by the removed
   * PC and stay, `untold` are off and learn of it when they next link.
   */
  async remove(id: string): Promise<{ kept: string[]; untold: string[] }> {
    if (this.joinLinks.turnAway(id)) return { kept: [], untold: [] };
    this.requireComputer('remove PCs');
    const kept = await this.list.remove(id);
    return { kept, untold: await this.tellOthers() };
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

  private requireComputer(action: string): void {
    if (this.kind !== 'computer')
      throw new Error(`${this.name} is a worker. Only a computer can ${action}.`);
  }

  private async goOnline(): Promise<void> {
    if (!this.store.state.claimed) {
      await claimHandle(this.relayUrl, pcAddress(this.store.id), this.store.identity);
      await this.store.change((draft) => {
        draft.claimed = true;
      });
    }
    this.relay.start();
    if (this.connected) return;
    await once(this.events, 'connected', { signal: AbortSignal.timeout(CONNECT_MS) }).catch(() => {
      throw noRelay();
    });
  }

  /** Repeats a step whose line was lost, until it works or the other PC stays away for a minute. */
  private async comeBack<T>(step: () => Promise<T>, gaveUp: string): Promise<T> {
    let lostAt: number | null = null;
    for (;;) {
      try {
        return await step();
      } catch (error) {
        if (error instanceof PipeClosed) lostAt = Date.now();
        else if (lostAt === null || !(error instanceof Unreachable)) throw error;
        if (this.stopping.signal.aborted || Date.now() - lostAt > COME_BACK_MS)
          throw new Error(gaveUp);
      }
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  }

  private async admit({ id, hello, pipe, letThrough }: ProvenCaller): Promise<void> {
    const isNew = !this.list.get(id);
    try {
      await this.joinLinks.admit(id, hello, () => {
        letThrough();
        pipe.send({ type: 'waiting' } satisfies LinkGreeting);
      });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      await pipe.closeWith({ type: 'refused', reason: error.message, removal: error.removal });
      return;
    }
    const pc = this.list.get(id);
    if (isNew && pc?.kind === 'worker') void this.tellOthers(id);
    if (!pc || pipe.closed) {
      pipe.close();
      return;
    }
    letThrough();
    pipe.send({
      type: 'welcome',
      name: this.name,
      kind: pc.kind,
      startId: this.desk.startId,
    } satisfies LinkGreeting);
    this.openLink(pc, hello.startId, pipe, true);
  }

  private openLinkWith(pcId: string): PcLink | undefined {
    return [...this.links].find((link) => link.pcId === pcId && !link.closed);
  }

  private linkTo(pcId: string): Promise<PcLink> {
    const open = this.openLinkWith(pcId);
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
    if (!pc) throw new Error('This PC is not on your list.');
    try {
      const { pipe, welcome } = await this.dial(pc);
      return this.openLink(pc, welcome.startId, pipe, false);
    } catch (error) {
      if (error instanceof Refused && error.removal) await this.learnRemoval(error.removal);
      throw error;
    }
  }

  private openLink(pc: ListedPc, startId: string, pipe: SealedPipe, incoming: boolean): PcLink {
    // The list may have changed while the two PCs greeted each other.
    if (this.stopping.signal.aborted || !this.list.get(pc.id)) {
      pipe.close();
      throw new Error(`${pc.name} is no longer linked.`);
    }
    for (const link of this.links) {
      // A PC that dials again has lost its earlier line.
      if (incoming && link.incoming && link.pcId === pc.id) link.close();
      if (link.closed) this.links.delete(link);
    }
    const link = new PcLink(pc.id, startId, incoming, pipe, {
      answer: (call) => this.desk.answer(pc.id, call),
      refused: ({ removal }) => {
        // If it can't be saved, the next refusal brings it again.
        if (removal) this.learnRemoval(removal).catch(() => undefined);
      },
    });
    this.links.add(link);
    // After the call this link was opened for, which would otherwise wait for the
    // tunnel's next packet. A list that does not arrive is sent with the next link.
    if (this.kind === 'computer')
      setImmediate(() => {
        this.tell(link).catch(() => undefined);
      });
    return link;
  }

  private learnRemoval(removal: RemovedPc): Promise<void> {
    return this.list.merge({ added: [], removed: [removal] });
  }

  private async tell(link: PcLink): Promise<void> {
    const pc = this.list.get(link.pcId);
    if (!pc) return;
    await link.call({
      id: crypto.randomUUID(),
      method: 'list.sync',
      input: this.list.signedListFor(pc.kind),
      startId: link.startId,
      age: 0,
    });
  }

  private tellOthers(except?: string): Promise<string[]> {
    return this.reach(this.list.pcs.filter((pc) => pc.id !== except));
  }

  /** Links with each PC, which swaps the lists. Returns the names of those that did not answer. */
  private async reach(pcs: readonly ListedPc[]): Promise<string[]> {
    const missed = await Promise.all(
      pcs.map(async ({ id, name }) => {
        try {
          const open = this.openLinkWith(id);
          if (open && this.kind === 'computer') await this.tell(open);
          else await this.linkTo(id);
          return [];
        } catch {
          return [name];
        }
      }),
    );
    return missed.flat();
  }

  private dropUnlisted(): void {
    for (const link of this.links) {
      if (link.closed || this.list.get(link.pcId)) continue;
      void link.refuse({
        type: 'refused',
        reason: `This PC is no longer on ${this.name}’s list.`,
        removal: this.list.removal(link.pcId),
      });
    }
  }

  private dial(
    to: { id: string; name: string },
    join?: string,
    onWaiting?: () => void,
  ): ReturnType<typeof dialPc> {
    const { identity } = this.store;
    return dialPc({
      relayUrl: this.relayUrl,
      to,
      budget: this.budget,
      signal: this.stopping.signal,
      hello: async (proof) =>
        ({
          type: 'hello',
          key: identity.publicKey,
          name: this.name,
          signature: await signIdentity(identity.privateKey, proof),
          startId: this.desk.startId,
          join,
        }) satisfies LinkHello,
      onWaiting,
    });
  }
}
