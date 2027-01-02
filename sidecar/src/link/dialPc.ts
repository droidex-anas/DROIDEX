import { EventEmitter, once } from 'node:events';
import WebSocket from 'ws';
import * as wire from '@droidex/protocol/wire';
import * as remote from '../../../packages/remote/src/index.js';
import { claimHandle, rawText, RelayConnection } from '../remote/relayConnection.js';
import { pcAddress, type LinkStore } from './linkStore.js';
import { PcLink, PipeClosed } from './pcLink.js';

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
  onWaiting?: () => void;
}
export async function dialPc(dial: Dial) {
  const { pipe, key } = await openPipe(dial);
  pipe.trusted = true;
  const giveUp = pipe.close.bind(pipe);
  const deadline = setTimeout(giveUp, ANSWER_MS);
  dial.signal.addEventListener('abort', giveUp);
  let waiting = false;
  try {
    const hello = await dial.hello(pipe.helloProof);
    dial.signal.throwIfAborted();
    pipe.send(hello);
    for (;;) {
      const parsed = wire.linkGreetingSchema.safeParse(await pipe.next());
      if (!parsed.success) throw new Error('Invalid greeting');
      const greeting = parsed.data;
      if (greeting.type === 'welcome') return { pipe, key, welcome: greeting };
      if (greeting.type === 'refused')
        throw new Refused(greeting.reason, Boolean(greeting.notListed));
      // Only a first-time join with a link may wait for Allow; a listed PC must answer.
      if (!hello.join) throw noAnswer(dial.to.name);
      clearTimeout(deadline);
      waiting = true;
      dial.onWaiting?.();
    }
  } catch (error) {
    pipe.close();
    throw error instanceof PipeClosed && !waiting ? noAnswer(dial.to.name) : error;
  } finally {
    clearTimeout(deadline);
    dial.signal.removeEventListener('abort', giveUp);
  }
}

function openPipe({ relayUrl, to }: Dial) {
  return new Promise<{ pipe: PcLink; key: wire.PcKey }>((resolve, reject) => {
    const address = pcAddress(to.id);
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
      const { channel, clientHello } = await remote.acceptHostHello(address, to.id, payload);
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
          problem = noAnswer(to.name);
          if (msg.laptopOnline !== true) {
            const m = `${to.name} is off or has no internet. Start DROIDEX there and try again.`;
            giveUp(new Unreachable(m));
          }
        } else if (msg.type === 'forward' && pipe) pipe.receive(msg.payload);
        else if (msg.type === 'forward' && !greeted) {
          greeted = true;
          const wrong = `Something else answered in place of ${to.name}, so nothing was sent to it.`;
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
  pipe: PcLink;
  letThrough: () => void;
}
interface Caller {
  handshake: remote.HostHandshake;
  pipe?: Promise<PcLink>;
  deadline: ReturnType<typeof setTimeout>;
}
const onPipe = (c: Caller, fn: (p: PcLink) => void) => void c.pipe?.then(fn, () => undefined);

export class IncomingLinks {
  private readonly callers = new Map<string, Caller>();
  private readonly events = new EventEmitter();
  readonly relay: RelayConnection;
  private connected = false;
  constructor(
    private readonly store: LinkStore,
    private readonly opts: {
      relayUrl: string;
      budget: remote.SendBudget;
      signal: AbortSignal;
      admit: (caller: ProvenCaller) => Promise<void>;
      onConnected: () => void;
    },
  ) {
    this.relay = new RelayConnection(() => {
      const { identity } = store;
      return { origin: opts.relayUrl, handle: pcAddress(identity.id), identity };
    }, this);
  }
  async goOnline(): Promise<void> {
    const { identity } = this.store;
    const checkRunning = () => {
      if (this.opts.signal.aborted) throw new Error('This PC was stopped.');
    };
    if (!this.store.state.claimed) {
      await claimHandle(this.opts.relayUrl, pcAddress(identity.id), identity);
      checkRunning();
      await this.store.change((draft) => {
        if (!this.opts.signal.aborted) draft.claimed = true;
      });
    }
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
    this.opts.onConnected();
  }
  async open(peerId: string, isCurrent: () => boolean): Promise<void> {
    const { identity } = this.store;
    const handshake = await remote.createHostHello(pcAddress(identity.id), identity);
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
  }
  private cut(peerId: string): void {
    if (!this.callers.has(peerId)) return;
    this.close(peerId);
    this.relay.send({ type: 'disconnect-peer', peerId });
  }
  private async seal(peerId: string, handshake: remote.HostHandshake, clientHello: unknown) {
    const address = pcAddress(this.store.identity.id);
    const channel = await remote.finishHostHello(address, handshake, clientHello);
    const write = (payload: unknown) => {
      if (this.callers.has(peerId)) this.relay.send({ type: 'forward', peerId, payload });
    };
    return new PcLink(
      channel,
      { write, close: this.cut.bind(this, peerId) },
      { budget: this.opts.budget, relayCountsFrames: this.relay.countsFrames },
    );
  }
  private async prove(peerId: string, caller: Caller, pipe: PcLink): Promise<void> {
    const parsed = wire.linkHelloSchema.safeParse(await pipe.next());
    if (!parsed.success) throw new Error('Invalid hello');
    const hello = parsed.data;
    if (!(await remote.verifyIdentity(hello.key, pipe.helloProof, hello.signature)))
      throw new Error('The signature is wrong');
    clearTimeout(caller.deadline);
    const letThrough = this.relay.send.bind(this.relay, { type: 'authorize-peer', peerId });
    await this.opts.admit({ id: await remote.fingerprint(hello.key), hello, pipe, letThrough });
  }
}
