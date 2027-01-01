import { linkPartSchema } from '@droidex/protocol/wire';
import {
  isRecord,
  MAX_WAITING_FRAMES,
  SendBudget,
  Tunnel,
  type SecureChannel,
} from '../../../packages/remote/src/index.js';

/** The largest message, call or answer, in characters of JSON. */
const MAX_MESSAGE_CHARS = 1024 * 1024;
// A message above this travels in parts, and small ones go in between.
const SMALL_CHARS = 16_000;
const PART_CHARS = 32_000;
// The tunnel packs up to 4 MiB of waiting messages together.
const MAX_PACKET_CHARS = 5 * 1024 * 1024;
// Before the other side has proved who it is, it may send one small message.
const MAX_STRANGER_CHARS = 4 * 1024;
const MAX_UNREAD = 64;
const LAST_WORDS_MS = 2000;

/** What all links of this PC may send together: half of the relay's 1 MiB a second. */
export class LinkBudget {
  readonly all = new SendBudget({ bytesPerSecond: 512 * 1024, framesPerSecond: 180 });
  /** The share of big messages, so that there is always room for a small one. */
  readonly big = new SendBudget({ bytesPerSecond: 384 * 1024, framesPerSecond: 60 });
}

/** The line was lost after the other PC had answered, so it may come back. */
export class PipeClosed extends Error {
  constructor() {
    super('The line was lost.');
  }
}

/** Messages both ways over one sealed connection. Small ones overtake big ones. */
export class SealedPipe {
  closed = false;
  private trusted = false;
  private readonly tunnel: Tunnel;
  private frames: Promise<void> = Promise.resolve();
  private waitingFrames = 0;
  private parts: { text: string; last: boolean }[] = [];
  private partTimer: ReturnType<typeof setTimeout> | undefined;
  private arriving = '';
  private unread: unknown[] = [];
  private onMessage: ((message: unknown) => void) | undefined;
  private onClose: (() => void) | undefined;

  constructor(
    private readonly channel: SecureChannel,
    private readonly line: { write: (payload: unknown) => void; close: () => void },
    private readonly budget: LinkBudget,
  ) {
    const maxReceiveChars = () => (this.trusted ? MAX_PACKET_CHARS : MAX_STRANGER_CHARS);
    this.tunnel = new Tunnel({
      budget: budget.all,
      get maxReceiveChars() {
        return maxReceiveChars();
      },
      write: async (frame) => {
        line.write(await channel.encrypt(frame));
      },
      deliver: (message) => {
        this.deliver(message);
      },
      drained: () => {
        this.sendPart();
      },
      fail: () => {
        this.close();
      },
    });
  }

  /** What the calling PC signs to prove its key, on this connection only. */
  get helloProof(): string {
    return `droidex-link:hello:1|${this.channel.challenge}`;
  }

  /** From now on the other side may send big messages. */
  trust(): void {
    this.trusted = true;
  }

  send(message: unknown): void {
    const text = JSON.stringify(message);
    if (text.length > MAX_MESSAGE_CHARS)
      throw new Error('This is too big to send to another PC at once. The limit is 1 MB.');
    if (text.length <= SMALL_CHARS) {
      this.tunnel.send(message);
      return;
    }
    for (let start = 0; start < text.length; start += PART_CHARS) {
      const end = start + PART_CHARS;
      this.parts.push({ text: text.slice(start, end), last: end >= text.length });
    }
    this.sendPart();
  }

  /** Takes one sealed frame from the relay. Anything invalid closes the pipe. */
  receive(payload: unknown): void {
    if (++this.waitingFrames > MAX_WAITING_FRAMES) this.close();
    this.frames = this.frames
      .then(async () => {
        if (!this.closed) await this.tunnel.receive(await this.channel.decrypt(payload));
        this.waitingFrames--;
      })
      .catch(() => {
        this.close();
      });
  }

  /** The next message, while the two sides still greet each other. */
  next(): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const take = (message: unknown) => {
        this.onMessage = undefined;
        resolve(message);
      };
      this.listen(take, () => {
        reject(new PipeClosed());
      });
    });
  }

  /** Hands over every further message, beginning with those that already came. */
  listen(onMessage: (message: unknown) => void, onClose: () => void): void {
    this.onMessage = onMessage;
    this.onClose = onClose;
    try {
      this.handUnread();
    } catch {
      this.close();
    }
    if (this.closed) onClose();
  }

  /** The line is gone. What had already arrived, such as a refusal, is still read. */
  lineEnded(): void {
    void this.frames.then(() => {
      this.close();
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.partTimer);
    this.parts = [];
    this.tunnel.close();
    this.line.close();
    this.onClose?.();
  }

  /** Sends one last message and closes once it has left, or soon after. */
  async closeWith(message: unknown): Promise<void> {
    this.send(message);
    const timer = setTimeout(() => {
      this.close();
    }, LAST_WORDS_MS);
    await this.tunnel.flush();
    clearTimeout(timer);
    this.close();
  }

  private sendPart(): void {
    const part = this.parts.at(0);
    if (!part || this.partTimer || this.tunnel.queuedChars > 0) return;
    const wait = this.budget.big.reserve(Math.ceil((part.text.length * 4) / 3));
    if (wait > 0) {
      this.partTimer = setTimeout(() => {
        this.partTimer = undefined;
        this.sendPart();
      }, wait);
      return;
    }
    this.parts.shift();
    this.tunnel.send({ type: 'part', ...part });
  }

  private deliver(message: unknown): void {
    if (!isRecord(message) || message.type !== 'part') {
      this.hand(message);
      return;
    }
    const part = linkPartSchema.parse(message);
    this.arriving += part.text;
    if (this.arriving.length > MAX_MESSAGE_CHARS) throw new Error('Message too big');
    if (!part.last) return;
    const text = this.arriving;
    this.arriving = '';
    this.hand(JSON.parse(text));
  }

  private handUnread(): void {
    while (this.onMessage && this.unread.length > 0) this.onMessage(this.unread.shift());
  }

  private hand(message: unknown): void {
    if (this.onMessage) this.onMessage(message);
    else if (this.unread.push(message) > MAX_UNREAD)
      throw new Error('Too many messages before the greeting');
  }
}
