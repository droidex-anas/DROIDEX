import { EventEmitter, once } from 'node:events';
import { linkHelloSchema } from '@droidex/protocol/wire';
import type { LinkHello } from '@droidex/protocol/wire';
import {
  createHostHello,
  fingerprint,
  finishHostHello,
  verifyIdentity,
  type HostHandshake,
} from '../../../packages/remote/src/index.js';
import { claimHandle, RelayConnection } from '../remote/relayConnection.js';
import { noRelay } from './dialPc.js';
import { pcAddress, type LinkStore } from './linkStore.js';
import { SealedPipe, type LinkBudget } from './sealedPipe.js';

const CONNECT_MS = 10_000;
const PROVE_MS = 30_000;

/** A PC that proved it owns the key with this fingerprint. Nothing else is decided yet. */
export interface ProvenCaller {
  id: string;
  hello: LinkHello;
  pipe: SealedPipe;
  /** Lifts the relay's tight limits for strangers. */
  letThrough: () => void;
}

interface Caller {
  handshake: HostHandshake;
  pipe?: Promise<SealedPipe>;
  deadline: ReturnType<typeof setTimeout>;
}

interface Options {
  relayUrl: string;
  budget: LinkBudget;
  admit: (caller: ProvenCaller) => Promise<void>;
  onConnected: () => void;
}

/** This PC's own address at the relay, and the PCs that dial it. */
export class IncomingLinks {
  private readonly callers = new Map<string, Caller>();
  private readonly events = new EventEmitter();
  private readonly relay: RelayConnection;
  private connected = false;

  constructor(
    private readonly store: LinkStore,
    private readonly options: Options,
  ) {
    this.relay = new RelayConnection(() => {
      const { identity } = store;
      return { origin: options.relayUrl, handle: pcAddress(identity.id), identity };
    }, this);
  }

  start(): void {
    this.relay.start();
  }
  stop(): void {
    this.relay.stop();
  }

  /** Claims the address if it isn't yet, and returns once other PCs can dial it. */
  async goOnline(): Promise<void> {
    if (!this.store.state.claimed) {
      const { identity } = this.store;
      await claimHandle(this.options.relayUrl, pcAddress(identity.id), identity);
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

  // From here on, what RelayConnection reports.

  status(status: string): void {
    this.connected = status === 'connected';
    if (!this.connected) return;
    this.events.emit('connected');
    this.options.onConnected();
  }

  async open(peerId: string, isCurrent: () => boolean): Promise<void> {
    const { identity } = this.store;
    const handshake = await createHostHello(pcAddress(identity.id), identity);
    if (!isCurrent()) return;
    const deadline = setTimeout(() => {
      this.cut(peerId);
    }, PROVE_MS);
    this.callers.set(peerId, { handshake, deadline });
    this.relay.send({ type: 'forward', peerId, payload: handshake.hello });
  }

  payload(peerId: string, payload: unknown): void {
    const caller = this.callers.get(peerId);
    if (!caller) return;
    if (caller.pipe) {
      withPipe(caller, (pipe) => {
        pipe.receive(payload);
      });
      return;
    }
    caller.pipe = this.seal(peerId, caller.handshake, payload);
    caller.pipe
      .then((pipe) => this.prove(peerId, caller, pipe))
      .catch(() => {
        this.cut(peerId);
      });
  }

  close(peerId: string): void {
    const caller = this.callers.get(peerId);
    if (!caller) return;
    this.callers.delete(peerId);
    clearTimeout(caller.deadline);
    withPipe(caller, (pipe) => {
      pipe.lineEnded();
    });
  }

  disconnected(): void {
    for (const peerId of [...this.callers.keys()]) this.close(peerId);
  }

  private cut(peerId: string): void {
    if (!this.callers.has(peerId)) return;
    this.close(peerId);
    this.relay.send({ type: 'disconnect-peer', peerId });
  }

  private async seal(
    peerId: string,
    handshake: HostHandshake,
    clientHello: unknown,
  ): Promise<SealedPipe> {
    const address = pcAddress(this.store.identity.id);
    const channel = await finishHostHello(address, handshake, clientHello);
    const write = (payload: unknown) => {
      if (this.callers.has(peerId)) this.relay.send({ type: 'forward', peerId, payload });
    };
    const close = () => {
      this.cut(peerId);
    };
    return new SealedPipe(channel, { write, close }, this.options.budget);
  }

  private async prove(peerId: string, caller: Caller, pipe: SealedPipe): Promise<void> {
    const hello = linkHelloSchema.parse(await pipe.next());
    if (!(await verifyIdentity(hello.key, pipe.helloProof, hello.signature)))
      throw new Error('The signature is wrong');
    clearTimeout(caller.deadline);
    const letThrough = () => {
      this.relay.send({ type: 'authorize-peer', peerId });
    };
    await this.options.admit({ id: await fingerprint(hello.key), hello, pipe, letThrough });
  }
}

/** A handshake that failed is dealt with where it began. */
function withPipe({ pipe }: Caller, use: (pipe: SealedPipe) => void): void {
  pipe?.then(use, () => undefined);
}
