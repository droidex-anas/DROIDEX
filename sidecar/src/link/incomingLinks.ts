import { linkHelloSchema } from '@droidex/protocol/wire';
import type { LinkHello } from '@droidex/protocol/wire';
import {
  createHostHello,
  fingerprint,
  finishHostHello,
  verifyIdentity,
  type HostHandshake,
  type Identity,
} from '../../../packages/remote/src/index.js';
import type { RelayConnection } from '../remote/relayConnection.js';
import { SealedPipe, type LinkBudget } from './sealedPipe.js';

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

/** The sockets other PCs opened to this PC's address. */
export class IncomingLinks {
  private readonly callers = new Map<string, Caller>();

  constructor(
    private readonly options: {
      self: () => { identity: Identity; address: string };
      send: RelayConnection['send'];
      budget: LinkBudget;
      admit: (caller: ProvenCaller) => Promise<void>;
    },
  ) {}

  async open(peerId: string, isCurrent: () => boolean): Promise<void> {
    const { identity, address } = this.options.self();
    const handshake = await createHostHello(address, identity);
    if (!isCurrent()) return;
    const deadline = setTimeout(() => {
      this.cut(peerId);
    }, PROVE_MS);
    this.callers.set(peerId, { handshake, deadline });
    this.forward(peerId, handshake.hello);
  }

  receive(peerId: string, payload: unknown): void {
    const caller = this.callers.get(peerId);
    if (!caller) return;
    if (caller.pipe) {
      // A failed handshake is handled where it began.
      caller.pipe.then(
        (pipe) => {
          pipe.receive(payload);
        },
        () => undefined,
      );
      return;
    }
    caller.pipe = this.seal(peerId, caller.handshake, payload);
    caller.pipe
      .then((pipe) => this.prove(peerId, caller, pipe))
      .catch(() => {
        this.cut(peerId);
      });
  }

  gone(peerId: string): void {
    const caller = this.callers.get(peerId);
    if (!caller) return;
    this.callers.delete(peerId);
    clearTimeout(caller.deadline);
    caller.pipe?.then(
      (pipe) => {
        pipe.lineEnded();
      },
      () => undefined,
    );
  }

  allGone(): void {
    for (const peerId of [...this.callers.keys()]) this.gone(peerId);
  }

  private cut(peerId: string): void {
    if (!this.callers.has(peerId)) return;
    this.gone(peerId);
    this.options.send({ type: 'disconnect-peer', peerId });
  }

  private forward(peerId: string, payload: unknown): void {
    if (this.callers.has(peerId)) this.options.send({ type: 'forward', peerId, payload });
  }

  private async seal(
    peerId: string,
    handshake: HostHandshake,
    clientHello: unknown,
  ): Promise<SealedPipe> {
    const channel = await finishHostHello(this.options.self().address, handshake, clientHello);
    return new SealedPipe(
      channel,
      {
        write: (payload) => {
          this.forward(peerId, payload);
        },
        close: () => {
          this.cut(peerId);
        },
      },
      this.options.budget,
    );
  }

  private async prove(peerId: string, caller: Caller, pipe: SealedPipe): Promise<void> {
    const hello = linkHelloSchema.parse(await pipe.next());
    if (!(await verifyIdentity(hello.key, pipe.helloProof, hello.signature)))
      throw new Error('The signature is wrong');
    clearTimeout(caller.deadline);
    await this.options.admit({
      id: await fingerprint(hello.key),
      hello,
      pipe,
      letThrough: () => {
        this.options.send({ type: 'authorize-peer', peerId });
      },
    });
  }
}
