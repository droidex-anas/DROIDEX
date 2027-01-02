import { linkMessageSchema } from '@droidex/protocol/wire';
import type { LinkAnswer, LinkCall, LinkRefused } from '@droidex/protocol/wire';
import * as remote from '../../../packages/remote/src/index.js';

const MAX_MESSAGE_CHARS = 1024 * 1024;
const MAX_PACKET_CHARS = 5 * 1024 * 1024;
const MAX_STRANGER_CHARS = 4 * 1024;
const MAX_UNREAD = 64;
const LAST_WORDS_MS = 2000;
const QUIET_MS = 5 * 60_000;
const CHECK_MS = 10_000;

export const linkBudget = () =>
  new remote.SendBudget({ bytesPerSecond: 512 * 1024, framesPerSecond: 180 });
export class PipeClosed extends Error {
  constructor() {
    super('The line was lost.');
  }
}
/** What the other PC said no to. Asking again brings the same answer. */
export class Declined extends Error {}
type Pending = [(value: unknown) => void, (error: Error) => void];
interface Owner {
  answer: (call: LinkCall) => Promise<LinkAnswer>;
  refused: (message: LinkRefused) => void;
}

/** One sealed connection: starts in handshake mode (`next`), then `attach`es for RPC calls. */
export class PcLink {
  closed = false;
  trusted = false;
  pcId = '';
  startId = '';
  private readonly tunnel: remote.Tunnel;
  private frames: Promise<void> = Promise.resolve();
  private waitingFrames = 0;
  private unread: unknown[] = [];
  private waiter?: Pending;
  private owner?: Owner;
  private readonly waiting = new Map<string, Pending>();
  private answering = 0;
  private quiet?: ReturnType<typeof setTimeout>;
  private check?: ReturnType<typeof setInterval>;
  private heard = false;
  constructor(
    private readonly channel: remote.SecureChannel,
    private readonly line: { write: (payload: unknown) => void; close: () => void },
    pace: { budget: remote.SendBudget; relayCountsFrames: boolean },
  ) {
    const maxChars = () => (this.trusted ? MAX_PACKET_CHARS : MAX_STRANGER_CHARS);
    this.tunnel = new remote.Tunnel({
      ...pace,
      get maxReceiveChars() {
        return maxChars();
      },
      write: async (frame) => {
        line.write(await channel.encrypt(frame));
      },
      deliver: this.deliver.bind(this),
      fail: this.close.bind(this),
    });
  }
  get helloProof(): string {
    return `droidex-link:hello:1|${this.channel.challenge}`;
  }
  send(message: unknown): void {
    if (JSON.stringify(message).length > MAX_MESSAGE_CHARS)
      throw new Error('This is too big to send to another PC at once. The limit is 1 MB.');
    this.tunnel.send(message);
  }
  receive(payload: unknown): void {
    if (++this.waitingFrames > remote.MAX_WAITING_FRAMES) this.close();
    const step = async () => {
      if (!this.closed) {
        const frame = await this.channel.decrypt(payload);
        this.heard = true;
        await this.tunnel.receive(frame);
      }
      this.waitingFrames--;
    };
    this.frames = this.frames.then(step).catch(this.close.bind(this));
  }
  next(): Promise<unknown> {
    if (this.unread.length > 0) return Promise.resolve(this.unread.shift());
    if (this.closed) return Promise.reject(new PipeClosed());
    return new Promise((resolve, reject) => {
      this.waiter = [resolve, reject];
    });
  }
  attach(pcId: string, startId: string, owner: Owner): this {
    this.pcId = pcId;
    this.startId = startId;
    this.owner = owner;
    this.trusted = true;
    this.stayOpen();
    try {
      while (this.unread.length > 0 && !this.closed) this.handle(this.unread.shift());
    } catch {
      this.close();
    }
    return this;
  }
  call(call: Omit<LinkCall, 'type'>): Promise<unknown> {
    if (this.closed) return Promise.reject(new PipeClosed());
    return new Promise((resolve, reject) => {
      this.send({ type: 'call', ...call } satisfies LinkCall);
      // A full send queue closes the link at once.
      if (this.closed) {
        reject(new PipeClosed());
        return;
      }
      this.waiting.set(call.id, [resolve, reject]);
      this.stayOpen();
      if (this.check) return;
      this.heard = true;
      this.check = setInterval(this.checkLine.bind(this), CHECK_MS).unref();
    });
  }
  /** A line can die without a close, and a call on it would then wait forever. */
  private checkLine(): void {
    if (this.waiting.size === 0) {
      clearInterval(this.check);
      this.check = undefined;
    } else if (this.heard) {
      this.heard = false;
      const ping = { method: 'ping', input: null, startId: this.startId, age: 0 };
      this.call({ id: crypto.randomUUID(), ...ping }).catch(() => undefined);
    } else this.close();
  }
  lineEnded(): void {
    void this.frames.then(this.close.bind(this));
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.quiet);
    clearInterval(this.check);
    this.tunnel.close();
    this.line.close();
    this.waiter?.[1](new PipeClosed());
    this.waiter = undefined;
    for (const [, reject] of this.waiting.values()) reject(new PipeClosed());
    this.waiting.clear();
  }
  async closeWith(message: unknown): Promise<void> {
    this.send(message);
    const timer = setTimeout(this.close.bind(this), LAST_WORDS_MS);
    await this.tunnel.flush();
    clearTimeout(timer);
    this.close();
  }
  private deliver(message: unknown): void {
    if (this.owner) this.handle(message);
    else if (this.waiter) {
      const [resolve] = this.waiter;
      this.waiter = undefined;
      resolve(message);
    } else if (this.unread.push(message) > MAX_UNREAD)
      throw new Error('Too many messages before the greeting');
  }
  private handle(value: unknown): void {
    const parsed = linkMessageSchema.safeParse(value);
    if (!parsed.success) throw new Error('Invalid link message');
    const msg = parsed.data;
    this.stayOpen();
    if (msg.type === 'call') void this.answer(msg);
    else if (msg.type === 'refused') this.owner?.refused(msg);
    else {
      const pending = this.waiting.get(msg.id);
      this.waiting.delete(msg.id);
      if (msg.ok) pending?.[0](msg.value);
      else pending?.[1](new (msg.mayRetry ? Error : Declined)(msg.error));
    }
  }
  private async answer(call: LinkCall): Promise<void> {
    if (!this.owner) return;
    this.answering++;
    const answer = await this.owner.answer(call);
    this.answering--;
    if (this.closed) return;
    this.stayOpen();
    try {
      this.send(answer);
    } catch {
      const error = 'It was done, but the answer is over the limit of 1 MB.';
      this.send({ type: 'answer', id: call.id, ok: false, error } satisfies LinkAnswer);
    }
  }
  private stayOpen(): void {
    clearTimeout(this.quiet);
    this.quiet = setTimeout(() => {
      if (this.waiting.size > 0 || this.answering > 0) this.stayOpen();
      else this.close();
    }, QUIET_MS).unref();
  }
}
