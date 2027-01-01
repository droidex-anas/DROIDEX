import { linkMessageSchema } from '@droidex/protocol/wire';
import type { LinkAnswer, LinkCall, LinkRefused } from '@droidex/protocol/wire';
import { PipeClosed, type SealedPipe } from './sealedPipe.js';

const QUIET_MS = 5 * 60_000;

/** What the other PC said no to. Asking again brings the same answer. */
export class Declined extends Error {}

interface Waiting {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/** An open link to one PC. Either side may call the other. */
export class PcLink {
  private readonly waiting = new Map<string, Waiting>();
  private answering = 0;
  private quiet: ReturnType<typeof setTimeout> | undefined;

  constructor(
    readonly pcId: string,
    /** Which start of DROIDEX on the other PC this link leads to. */
    readonly startId: string,
    private readonly pipe: SealedPipe,
    private readonly owner: {
      answer: (call: LinkCall) => Promise<LinkAnswer>;
      refused: (message: LinkRefused) => void;
    },
  ) {
    this.stayOpen();
    pipe.trust();
    pipe.listen(
      (message) => {
        this.receive(message);
      },
      () => {
        clearTimeout(this.quiet);
        for (const call of this.waiting.values()) call.reject(new PipeClosed());
        this.waiting.clear();
      },
    );
  }

  get closed(): boolean {
    return this.pipe.closed;
  }

  /** Rejects with `PipeClosed` when the line is lost before the answer came. */
  call(call: Omit<LinkCall, 'type'>): Promise<unknown> {
    if (this.closed) return Promise.reject(new PipeClosed());
    return new Promise((resolve, reject) => {
      this.pipe.send({ type: 'call', ...call } satisfies LinkCall);
      this.waiting.set(call.id, { resolve, reject });
      this.stayOpen();
    });
  }

  close(): void {
    this.pipe.close();
  }

  refuse(message: LinkRefused): Promise<void> {
    return this.pipe.closeWith(message);
  }

  private receive(value: unknown): void {
    const message = linkMessageSchema.parse(value);
    this.stayOpen();
    if (message.type === 'call') void this.answer(message);
    else if (message.type === 'refused') {
      this.owner.refused(message);
      this.close();
    } else {
      const call = this.waiting.get(message.id);
      this.waiting.delete(message.id);
      if (message.ok) call?.resolve(message.value);
      else call?.reject(new (message.mayRetry ? Error : Declined)(message.error));
    }
  }

  private async answer(call: LinkCall): Promise<void> {
    this.answering++;
    const answer = await this.owner.answer(call);
    this.answering--;
    if (this.closed) return;
    this.stayOpen();
    try {
      this.pipe.send(answer);
    } catch {
      const error = 'It was done, but the answer is over the limit of 1 MB.';
      this.pipe.send({ type: 'answer', id: call.id, ok: false, error } satisfies LinkAnswer);
    }
  }

  /** Starts the five quiet minutes again, after which the link closes. */
  private stayOpen(): void {
    clearTimeout(this.quiet);
    this.quiet = setTimeout(() => {
      if (this.waiting.size > 0 || this.answering > 0) this.stayOpen();
      else this.close();
    }, QUIET_MS).unref();
  }
}
