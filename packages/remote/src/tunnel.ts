import { decodeBase64, encodeBase64, isRecord } from './crypto';

// One encrypted message must stay under SecureChannel's 46,000-byte plaintext
// cap; base64 chunk data needs no JSON escaping, so its length is exact.
const CHUNK_CHARS = 40_000;
// Raw packet text is already JSON, so it has no literal control characters.
// Three UTF-8 bytes per UTF-16 unit is its worst frame cost; these chunks stay
// safely below the plaintext cap even for non-ASCII text.
const RAW_CHUNK_CHARS = 15_000;
// Remote envelopes are repetitive enough that even small payloads often
// deflate enough to beat the tunnel's base64 framing cost.
const COMPRESS_ABOVE_CHARS = 256;
const PACKET_CHARS = 4 * 1024 * 1024;
// What may be on its way before the receiver confirms it. Bytes bound large
// transfers. The count lets small live updates follow each other without waiting
// a round trip, and stays under the 16 waiting frames at which older laptops drop
// a browser.
const WINDOW_BYTES = 220 * 1024;
const WINDOW_CHUNKS = 12;
// Relays from before 1.8.1 number the frames they forward and close a receiver
// with 16 frames or 256 KiB unconfirmed, counted over all of a laptop's browsers.
// This goes when the receipts for those relays do.
const COUNTING_RELAY_WINDOW_CHUNKS = 4;
// Every frame costs both ends a wake-up and counts against the relay's daily
// allowance, so small updates leave together and are confirmed together. The
// first after a pause still leaves at once.
const PACKET_INTERVAL_MS = 50;
const ACK_DELAY_MS = 100;
const ACK_AFTER_CHUNKS = 4;
const ACK_AFTER_CHARS = 60_000;
/** Enough for a full window of chunks and of acknowledgements to arrive at once. */
export const MAX_WAITING_FRAMES = 2 * WINDOW_CHUNKS + 8;
const MAX_QUEUED_CHARS = 64 * 1024 * 1024;

export interface SendLimits {
  bytesPerSecond: number;
  framesPerSecond: number;
}

// Below the relay's per-socket limits: the host may send 1 MiB and 480 frames
// a second. A browser takes its own from the relay's greeting; this is what the
// first relays allowed.
export const HOST_SEND_LIMITS: SendLimits = { bytesPerSecond: 800 * 1024, framesPerSecond: 400 };
const BROWSER_SEND_LIMITS: SendLimits = { bytesPerSecond: 200 * 1024, framesPerSecond: 100 };

export type TunnelFrame =
  | { type: 'chunk'; seq: number; end: boolean; zip: boolean; data: string }
  | { type: 'ack'; seq: number };

/** What a browser may send, given the `limits` a relay greeted it with. */
export function browserSendLimits(greeting: unknown): SendLimits {
  if (
    !isRecord(greeting) ||
    typeof greeting.bytesPerSecond !== 'number' ||
    typeof greeting.framesPerSecond !== 'number'
  )
    return BROWSER_SEND_LIMITS;
  return {
    bytesPerSecond: greeting.bytesPerSecond * 0.8,
    framesPerSecond: greeting.framesPerSecond * 0.8,
  };
}

/** Sliding one-second budget shared by every tunnel on one relay socket. */
export class SendBudget {
  private readonly sent: { at: number; bytes: number }[] = [];
  private bytes = 0;

  constructor(
    private readonly limits: SendLimits,
    private readonly now: () => number = Date.now,
  ) {}

  /** Reserves a frame and returns 0, or returns how many ms to wait first. */
  reserve(bytes: number): number {
    const now = this.now();
    while (this.sent.length > 0 && now - (this.sent[0]?.at ?? now) >= 1000) {
      this.bytes -= this.sent.shift()?.bytes ?? 0;
    }
    const fits =
      this.sent.length < this.limits.framesPerSecond &&
      (this.bytes + bytes <= this.limits.bytesPerSecond || this.sent.length === 0);
    if (fits) {
      this.sent.push({ at: now, bytes });
      this.bytes += bytes;
      return 0;
    }
    return Math.max(1, 1000 - (now - (this.sent[0]?.at ?? now)));
  }
}

/**
 * An ordered message stream over one SecureChannel. Queued messages travel
 * together as one packet, large packets are deflated and split into chunks,
 * and a small acknowledgement window paces the sender to the receiver.
 */
export class Tunnel {
  private outbox: string[] = [];
  private outboxChars = 0;
  private frames: { frame: TunnelFrame & { type: 'chunk' }; bytes: number }[] = [];
  private framesChars = 0;
  private sentSeq = 0;
  /** Wire bytes of each chunk sent but not yet acknowledged, oldest first. */
  private inFlight: number[] = [];
  private inFlightBytes = 0;
  private receivedSeq = 0;
  private ackDue = false;
  private ackTimer: ReturnType<typeof setTimeout> | null = null;
  private unconfirmedChunks = 0;
  private unconfirmedChars = 0;
  /** Runs for a moment after each packet; small messages sent meanwhile share the next. */
  private packTimer: ReturnType<typeof setTimeout> | null = null;
  private parts: string[] = [];
  private partsChars = 0;
  private pumping = false;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushWaiters: (() => void)[] = [];

  constructor(
    private readonly options: {
      write: (frame: TunnelFrame) => Promise<void>;
      deliver: (message: unknown) => void;
      fail: (error: unknown) => void;
      /** Called whenever the send queue empties, so a paused producer can resume. */
      drained?: () => void;
      budget: SendBudget;
      /** Whether this is an older relay, which limits the frames it has waiting. */
      relayCountsFrames?: boolean;
      /** Largest packet accepted from the other side, before and after inflation. */
      maxReceiveChars: number;
    },
  ) {}

  /** Characters waiting to be sent, so callers can shed load before the cap. */
  get queuedChars(): number {
    return this.outboxChars + this.framesChars;
  }

  send(message: unknown): void {
    if (this.closed) return;
    const text = JSON.stringify(message);
    if (this.queuedChars + text.length > MAX_QUEUED_CHARS) {
      this.fail(new Error('Remote send queue overflowed'));
      return;
    }
    this.outbox.push(text);
    this.outboxChars += text.length;
    void this.pump();
  }

  async receive(value: unknown): Promise<void> {
    if (this.closed) return;
    const frame = parseFrame(value);
    if (frame.type === 'ack') {
      if (frame.seq > this.sentSeq) throw new Error('Acknowledged an unsent remote frame');
      while (this.sentSeq - this.inFlight.length < frame.seq)
        this.inFlightBytes -= this.inFlight.shift() ?? 0;
      void this.pump();
      return;
    }
    if (frame.seq !== this.receivedSeq + 1) throw new Error('Remote frame out of order');
    this.receivedSeq = frame.seq;
    this.confirm(frame.data.length);
    this.partsChars += frame.data.length;
    if (this.partsChars > this.options.maxReceiveChars) throw new Error('Remote packet too large');
    this.parts.push(frame.data);
    if (!frame.end) return;
    const data = this.parts.join('');
    this.parts = [];
    this.partsChars = 0;
    const text = frame.zip ? await inflate(data, this.options.maxReceiveChars) : data;
    const messages: unknown = JSON.parse(text);
    if (!Array.isArray(messages)) throw new Error('Invalid remote packet');
    for (const message of messages) {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- A delivered message can close the tunnel.
      if (this.closed) return;
      this.options.deliver(message);
    }
  }

  private confirm(chars: number): void {
    this.unconfirmedChunks++;
    this.unconfirmedChars += chars;
    if (
      this.options.relayCountsFrames ||
      this.unconfirmedChunks >= ACK_AFTER_CHUNKS ||
      this.unconfirmedChars >= ACK_AFTER_CHARS
    )
      this.acknowledge();
    else
      this.ackTimer ??= setTimeout(() => {
        this.acknowledge();
      }, ACK_DELAY_MS);
  }

  private acknowledge(): void {
    if (this.ackTimer) clearTimeout(this.ackTimer);
    this.ackTimer = null;
    this.unconfirmedChunks = 0;
    this.unconfirmedChars = 0;
    this.ackDue = true;
    void this.pump();
  }

  /** Resolves once everything sent so far has been written, or the tunnel closes. */
  flush(): Promise<void> {
    if (this.closed || (this.queuedChars === 0 && !this.pumping)) return Promise.resolve();
    return new Promise((resolve) => this.flushWaiters.push(resolve));
  }

  close(): void {
    this.closed = true;
    for (const timer of [this.timer, this.ackTimer, this.packTimer]) if (timer) clearTimeout(timer);
    this.outbox = [];
    this.frames = [];
    this.outboxChars = 0;
    this.framesChars = 0;
    this.settleFlush();
  }

  private settleFlush(): void {
    const waiters = this.flushWaiters;
    this.flushWaiters = [];
    for (const resolve of waiters) resolve();
  }

  private fail(error: unknown): void {
    if (this.closed) return;
    this.close();
    this.options.fail(error);
  }

  private async pump(): Promise<void> {
    if (this.pumping || this.closed || this.timer) return;
    this.pumping = true;
    try {
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- close() can run while a frame is written.
      while (!this.closed) {
        const next = this.nextFrame();
        if (!next) {
          if (this.frames.length > 0 || this.outbox.length === 0 || !this.fits(0)) break;
          if (this.packTimer && this.outboxChars < CHUNK_CHARS) break;
          this.packTimer ??= setTimeout(() => {
            this.packTimer = null;
            if (this.outbox.length > 0) void this.pump();
          }, PACKET_INTERVAL_MS);
          await this.packOutbox();
          continue;
        }
        const { frame, bytes } = next;
        const wait = this.options.budget.reserve(bytes);
        if (wait > 0) {
          this.timer = setTimeout(() => {
            this.timer = null;
            void this.pump();
          }, wait);
          break;
        }
        if (frame.type === 'ack') this.ackDue = false;
        else {
          this.frames.shift();
          this.framesChars -= frame.data.length;
          frame.seq = ++this.sentSeq;
          this.inFlight.push(bytes);
          this.inFlightBytes += bytes;
        }
        await this.options.write(frame);
      }
    } catch (error) {
      this.fail(error);
    } finally {
      this.pumping = false;
    }
    // oxlint-disable-next-line typescript/no-unnecessary-condition -- close() can run while a frame is written.
    if (!this.closed && this.queuedChars === 0) {
      this.settleFlush();
      this.options.drained?.();
    }
  }

  private nextFrame(): { frame: TunnelFrame; bytes: number } | null {
    if (this.ackDue) return { frame: { type: 'ack', seq: this.receivedSeq }, bytes: ACK_BYTES };
    const next = this.frames.at(0);
    return next && this.fits(next.bytes) ? next : null;
  }

  private fits(bytes: number): boolean {
    const chunks = this.options.relayCountsFrames ? COUNTING_RELAY_WINDOW_CHUNKS : WINDOW_CHUNKS;
    return this.inFlight.length < chunks && this.inFlightBytes + bytes <= WINDOW_BYTES;
  }

  private async packOutbox(): Promise<void> {
    let count = 0;
    let chars = 0;
    while (count < this.outbox.length && (count === 0 || chars < PACKET_CHARS)) {
      chars += this.outbox[count]?.length ?? 0;
      count++;
    }
    const packet = `[${this.outbox.splice(0, count).join(',')}]`;
    this.outboxChars -= chars;
    if (packet.length <= COMPRESS_ABOVE_CHARS) {
      this.pushChunks(packet, false);
      return;
    }
    const data = encodeBase64(await deflate(packet));
    // Compressed bytes need base64 inside the plaintext frame, while raw JSON
    // only pays its own string escaping. Random or already-compressed payloads
    // can be smaller uncompressed. Compare in wire units: base64url is ASCII,
    // but raw JSON text costs UTF-8 bytes, up to three per non-ASCII character.
    const rawBytes = utf8Bytes(JSON.stringify(packet)) - 2;
    if (data.length < rawBytes) {
      this.pushChunks(data, true);
      return;
    }
    this.pushChunks(packet, false);
  }

  private pushChunks(data: string, zip: boolean): void {
    const chunkChars = zip ? CHUNK_CHARS : RAW_CHUNK_CHARS;
    for (let start = 0; start < data.length; start += chunkChars) {
      this.pushFrame({
        type: 'chunk',
        seq: 0,
        end: start + chunkChars >= data.length,
        zip,
        data: data.slice(start, start + chunkChars),
      });
    }
  }

  private pushFrame(frame: TunnelFrame & { type: 'chunk' }): void {
    this.frames.push({ frame, bytes: wireBytes(utf8Bytes(JSON.stringify(frame.data)) + 80) });
    this.framesChars += frame.data.length;
  }
}

// Ciphertext is base64 of the JSON plaintext plus the relay envelope. The
// plaintext costs UTF-8 bytes on the wire, not UTF-16 code units: non-ASCII
// text can cost three times its string length.
function wireBytes(plaintextBytes: number): number {
  return Math.ceil((plaintextBytes * 4) / 3 + 200);
}
const ACK_BYTES = wireBytes(40);

const textEncoder = new TextEncoder();

function utf8Bytes(value: string): number {
  return textEncoder.encode(value).length;
}

function parseFrame(value: unknown): TunnelFrame {
  if (isRecord(value) && Number.isSafeInteger(value.seq) && typeof value.seq === 'number') {
    if (value.type === 'ack') return { type: 'ack', seq: value.seq };
    if (
      value.type === 'chunk' &&
      typeof value.end === 'boolean' &&
      typeof value.zip === 'boolean' &&
      typeof value.data === 'string' &&
      value.data.length <= CHUNK_CHARS
    ) {
      return { type: 'chunk', seq: value.seq, end: value.end, zip: value.zip, data: value.data };
    }
  }
  throw new Error('Invalid remote frame');
}

async function deflate(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function inflate(data: string, maxChars: number): Promise<string> {
  const stream = new Blob([decodeBase64(data)])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    text += decoder.decode(value, { stream: true });
    if (text.length > maxChars) {
      await reader.cancel();
      throw new Error('Remote packet too large');
    }
  }
}
