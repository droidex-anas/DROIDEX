import { randomUUID } from 'node:crypto';
import {
  assertMessageSize,
  LINK_MAX_INFLIGHT_CALLS,
  LINK_MAX_MESSAGE_BYTES,
  LINK_SMALL_MESSAGE_BYTES,
  linkByteLength,
  parseLinkWireMessage,
  type LinkWireMessage,
  type PcInfo,
} from '../../../packages/protocol/src/link.js';
import type { Tunnel } from '../../../packages/remote/src/index.js';

export class LinkClosedError extends Error {
  constructor(message = 'The link closed.') {
    super(message);
    this.name = 'LinkClosedError';
  }
}

interface QueuedMessage {
  message: LinkWireMessage;
  bytes: number;
}

const TUNNEL_WATERMARK_CHARS = 16 * 1024;
const CALL_TIMEOUT_MS = 30_000;

/**
 * One sealed bidirectional call link over a Tunnel.
 * Prioritizes small messages ahead of large ones and closes after quiet idle time.
 */
export class PcLink {
  readonly openedAt = Date.now();
  closed = false;
  private smallQueue: QueuedMessage[] = [];
  private largeQueue: QueuedMessage[] = [];
  private waiting = new Map<
    string,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      progress?: (value: unknown) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private incomingInFlight = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    readonly pc: PcInfo,
    private readonly tunnel: Tunnel,
    private readonly onCall: (
      callId: string,
      method: string,
      args: unknown,
      progress: (value: unknown) => void,
    ) => Promise<unknown>,
    private readonly onClose: (reason: string) => void,
    private readonly idleCloseMs: number,
  ) {
    this.touch();
  }

  get busy(): boolean {
    return this.waiting.size > 0 || this.incomingInFlight > 0;
  }

  send(message: LinkWireMessage): void {
    if (this.closed) return;
    const encoded = assertMessageSize(message, LINK_MAX_MESSAGE_BYTES);
    const bytes = linkByteLength(encoded);
    const queue = bytes <= LINK_SMALL_MESSAGE_BYTES ? this.smallQueue : this.largeQueue;
    queue.push({ message, bytes });
    this.touch();
    this.drain();
  }

  drain(): void {
    while (!this.closed && this.tunnel.queuedChars < TUNNEL_WATERMARK_CHARS) {
      const next = this.smallQueue.shift() ?? this.largeQueue.shift();
      if (!next) break;
      this.tunnel.send(next.message);
    }
  }

  call(
    method: string,
    args: unknown,
    options?: { callId?: string; progress?: (value: unknown) => void; timeoutMs?: number },
  ): Promise<unknown> {
    if (this.closed) return Promise.reject(new LinkClosedError());
    if (this.waiting.size >= LINK_MAX_INFLIGHT_CALLS) {
      return Promise.reject(new Error('Too many calls in flight on this link. Try again shortly.'));
    }
    const id = options?.callId ?? randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`Call "${method}" timed out waiting for ${this.pc.name}.`));
      }, options?.timeoutMs ?? CALL_TIMEOUT_MS);
      timer.unref();
      this.waiting.set(id, { resolve, reject, progress: options?.progress, timer });
      try {
        this.send({ type: 'call', id, method, args });
      } catch (error) {
        clearTimeout(timer);
        this.waiting.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  receive(raw: unknown): void {
    if (this.closed) return;
    this.touch();
    const message = parseLinkWireMessage(raw);
    if (message.type === 'call') {
      this.handleIncomingCall(message.id, message.method, message.args);
      return;
    }
    if (message.type === 'progress') {
      this.waiting.get(message.id)?.progress?.(message.value);
      return;
    }
    if (message.type === 'result') {
      const entry = this.waiting.get(message.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.waiting.delete(message.id);
      if (message.ok) entry.resolve(message.value);
      else entry.reject(new Error(message.error));
    }
  }

  end(reason = 'closed'): void {
    if (this.closed) return;
    this.closed = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.smallQueue = [];
    this.largeQueue = [];
    this.tunnel.close();
    const error = new LinkClosedError(`The link to ${this.pc.name} closed (${reason}).`);
    for (const entry of this.waiting.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.waiting.clear();
    this.onClose(reason);
  }

  private handleIncomingCall(id: string, method: string, args: unknown): void {
    if (this.incomingInFlight >= LINK_MAX_INFLIGHT_CALLS) {
      this.send({ type: 'result', id, ok: false, error: 'Too many calls in flight.' });
      return;
    }
    this.incomingInFlight++;
    const sendProgress = (value: unknown) => {
      if (!this.closed) this.send({ type: 'progress', id, value });
    };
    void this.onCall(id, method, args, sendProgress)
      .then(
        (value) => {
          this.send({ type: 'result', id, ok: true, value });
        },
        (error: unknown) => {
          this.send({
            type: 'result',
            id,
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        },
      )
      .finally(() => {
        this.incomingInFlight--;
        this.touch();
      });
  }

  private touch(): void {
    if (this.closed || this.idleCloseMs <= 0) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.busy) {
        this.touch();
        return;
      }
      this.end('idle');
    }, this.idleCloseMs);
    this.idleTimer.unref();
  }
}
