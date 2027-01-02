import { EventEmitter, once } from 'node:events';
import WebSocket from 'ws';
import * as wire from '@droidex/protocol/wire';
import * as remote from '../../../packages/remote/src/index.js';
import { rawText, RelayConnection } from '../remote/relayConnection.js';
import { pcAddress } from './linkStore.js';
import { linkBudget, PcLink, PipeClosed } from './pcLink.js';

const ANSWER_MS = 10_000;
const PROVE_MS = 30_000;
export class Unreachable extends Error {}
export class Refused extends Error {
  constructor(
    reason: string,
    readonly notListed = false,
  ) {
    super(reason);
  }
}
const noRelay = () =>
  new Unreachable('Can’t reach the relay. Check your connection and try again.');
const noAnswer = (name: string) =>
  new Unreachable(`${name} did not answer. Try again in a moment.`);

interface Dial {
  relayUrl: string;
  to: { id: string; name: string };
  signal: AbortSignal;
  hello: (proof: string) => Promise<wire.LinkHello>;
}
export async function dialPc(dial: Dial) {
  const { to, signal } = dial;
  const { pipe, key } = await openPipe({
    relayUrl: dial.relayUrl,
    address: pcAddress(to.id),
    pin: to.id,
    name: to.name,
    nobodyThere: `${to.name} is off or has no internet. Start DROIDEX there and try again.`,
  });
  pipe.trusted = true;
  const giveUp = pipe.close.bind(pipe);
  const deadline = setTimeout(giveUp, ANSWER_MS);
  signal.addEventListener('abort', giveUp);
  let hello: wire.LinkHello | undefined;
  try {
    hello = await dial.hello(pipe.helloProof);
    signal.throwIfAborted();
    pipe.send(hello);
    const parsed = wire.linkGreetingSchema.safeParse(await pipe.next());
    if (!parsed.success) throw new Error('Invalid greeting');
    const greeting = parsed.data;
    if (greeting.type === 'refused')
      throw new Refused(greeting.reason, Boolean(greeting.notListed));
    return { pipe, key, welcome: greeting };
  } catch (error) {
    pipe.close();
    // Who joins may already be on the list there, and comes back to hear it.
    throw error instanceof PipeClosed && !hello?.join ? noAnswer(to.name) : error;
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort', giveUp);
  }
}

interface Place {
  relayUrl: string;
  address: string;
  /** The fingerprint of the key that has to answer there. */
  pin: string;
  name: string;
  /** What the user reads when nobody is there. */
  nobodyThere: string;
}
export function openPipe({ relayUrl, address, pin, name, nobodyThere }: Place) {
  return new Promise<{ pipe: PcLink; key: wire.PcKey }>((resolve, reject) => {
    const url = new URL(relayUrl);
    url.pathname = `/v1/handles/${address}/socket`;
    const socket = new WebSocket(url, { maxPayload: remote.MAX_RELAY_FRAME_BYTES });
    let pipe: PcLink | undefined;
    let limits: unknown;
    let greeted = false;
    let problem: Error = noRelay();
    const giveUp = (error = problem) => {
      problem = error;
      socket.terminate();
    };
    const sendRaw = (data: string) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(data);
    };
    const write = (payload: unknown) => {
      sendRaw(JSON.stringify({ type: 'forward', payload }));
    };
    const deadline = setTimeout(giveUp, ANSWER_MS);
    let silent = false;
    const heartbeat = setInterval(() => {
      if (silent) socket.terminate();
      else sendRaw('ping');
      silent = true;
    }, ANSWER_MS).unref();
    const accept = async (payload: unknown, relayCountsFrames: boolean) => {
      const { channel, clientHello } = await remote.acceptHostHello(address, pin, payload);
      const parsed = wire.pcKeySchema.safeParse(
        remote.isRecord(payload) ? payload.publicKey : null,
      );
      if (!parsed.success) throw new Error('Invalid key');
      write(clientHello);
      pipe = new PcLink(
        channel,
        { write, close: socket.close.bind(socket) },
        { budget: new remote.SendBudget(remote.browserSendLimits(limits)), relayCountsFrames },
      );
      clearTimeout(deadline);
      resolve({ pipe, key: parsed.data });
    };
    socket.on('message', (raw) => {
      silent = false;
      const text = rawText(raw);
      if (text === 'pong') return;
      try {
        const msg: unknown = JSON.parse(text);
        if (!remote.isRecord(msg)) return;
        // Relays from before 1.8.1 cut a line whose frames nobody confirms.
        const isCounted = typeof msg.deliveryId === 'number';
        if (isCounted) sendRaw(JSON.stringify({ type: 'received', deliveryId: msg.deliveryId }));
        if (msg.type === 'relay-ready') {
          limits = msg.limits;
          problem = noAnswer(name);
          if (msg.laptopOnline !== true) giveUp(new Unreachable(nobodyThere));
        } else if (msg.type === 'forward' && pipe) pipe.receive(msg.payload);
        else if (msg.type === 'forward' && !greeted) {
          greeted = true;
          const wrong = `Something else answered in place of ${name}, so nothing was sent to it.`;
          accept(msg.payload, isCounted).catch(() => {
            giveUp(new Error(wrong));
          });
        }
      } catch {
        socket.terminate();
      }
    });
    socket.on('error', socket.terminate.bind(socket));
    socket.on('close', () => {
      clearTimeout(deadline);
      clearInterval(heartbeat);
      pipe?.lineEnded();
      reject(problem);
    });
  });
}

export interface ProvenCaller {
  id: string;
  hello: wire.LinkHello;
}
/** Checks that a PC which calls has the key it names. */
export async function readHello(pipe: PcLink): Promise<ProvenCaller> {
  const parsed = wire.linkHelloSchema.safeParse(await pipe.next());
  if (!parsed.success) throw new Error('Invalid hello');
  const hello = parsed.data;
  if (!(await remote.verifyIdentity(hello.key, pipe.helloProof, hello.signature)))
    throw new Error('The signature is wrong');
  return { id: await remote.fingerprint(hello.key), hello };
}

interface Caller {
  handshake: remote.HostHandshake;
  pipe?: Promise<PcLink>;
  deadline: ReturnType<typeof setTimeout>;
}
const onPipe = (c: Caller, fn: (p: PcLink) => void) => void c.pipe?.then(fn, () => undefined);

interface Opts<Proven> {
  relayUrl: string;
  address: string;
  identity: remote.Identity;
  signal: AbortSignal;
  /** Cuts the line of a caller when it throws. */
  prove: (pipe: PcLink) => Promise<Proven>;
  /** `letThrough` lifts the limits that the relay has for strangers. */
  admit: (proven: Proven, pipe: PcLink, letThrough: () => void) => Promise<void>;
  onConnected?: () => void;
  /** Only after it was connected. */
  onDisconnected?: () => void;
  /** Called when someone is there already, and it stops instead of taking their place. */
  onTaken?: () => void;
}
/** One address at the relay, and the lines of those who call there. */
export class IncomingLinks<Proven> {
  private readonly callers = new Map<string, Caller>();
  private readonly events = new EventEmitter();
  private readonly budget = linkBudget();
  readonly relay: RelayConnection;
  private connected = false;
  constructor(private readonly opts: Opts<Proven>) {
    const { relayUrl: origin, address: handle, identity, onTaken } = opts;
    this.relay = new RelayConnection(() => ({ origin, handle, identity, onTaken }), this);
  }
  async goOnline(): Promise<void> {
    const checkRunning = () => {
      if (this.opts.signal.aborted) throw new Error('This PC was stopped.');
    };
    checkRunning();
    this.relay.start();
    if (this.connected) return;
    await once(this.events, 'connected', {
      signal: AbortSignal.any([AbortSignal.timeout(ANSWER_MS), this.opts.signal]),
    }).catch(() => {
      throw this.opts.signal.aborted ? new Error('This PC was stopped.') : noRelay();
    });
    checkRunning();
  }
  status(status: string): void {
    this.connected = status === 'connected';
    if (!this.connected) return;
    this.events.emit('connected');
    this.opts.onConnected?.();
  }
  async open(peerId: string, isCurrent: () => boolean): Promise<void> {
    const { address, identity } = this.opts;
    const handshake = await remote.createHostHello(address, identity);
    if (!isCurrent()) return;
    this.callers.set(peerId, {
      handshake,
      deadline: setTimeout(this.cut.bind(this, peerId), PROVE_MS),
    });
    this.relay.send({ type: 'forward', peerId, payload: handshake.hello });
  }
  payload(peerId: string, payload: unknown): void {
    const caller = this.callers.get(peerId);
    if (!caller) return;
    if (caller.pipe) {
      onPipe(caller, (p) => {
        p.receive(payload);
      });
      return;
    }
    caller.pipe = this.seal(peerId, caller.handshake, payload);
    void caller.pipe
      .then((pipe) => this.prove(peerId, caller, pipe))
      .catch(this.cut.bind(this, peerId));
  }
  close(peerId: string): void {
    const caller = this.callers.get(peerId);
    if (!caller) return;
    this.callers.delete(peerId);
    clearTimeout(caller.deadline);
    onPipe(caller, (p) => {
      p.lineEnded();
    });
  }
  disconnected(): void {
    for (const peerId of [...this.callers.keys()]) this.close(peerId);
    if (this.connected) this.opts.onDisconnected?.();
  }
  private cut(peerId: string): void {
    if (!this.callers.has(peerId)) return;
    this.close(peerId);
    this.relay.send({ type: 'disconnect-peer', peerId });
  }
  private async seal(peerId: string, handshake: remote.HostHandshake, clientHello: unknown) {
    const channel = await remote.finishHostHello(this.opts.address, handshake, clientHello);
    const write = (payload: unknown) => {
      if (this.callers.has(peerId)) this.relay.send({ type: 'forward', peerId, payload });
    };
    return new PcLink(
      channel,
      { write, close: this.cut.bind(this, peerId) },
      { budget: this.budget, relayCountsFrames: this.relay.countsFrames },
    );
  }
  private async prove(peerId: string, caller: Caller, pipe: PcLink): Promise<void> {
    const proven = await this.opts.prove(pipe);
    clearTimeout(caller.deadline);
    const letThrough = this.relay.send.bind(this.relay, { type: 'authorize-peer', peerId });
    await this.opts.admit(proven, pipe, letThrough);
  }
}
