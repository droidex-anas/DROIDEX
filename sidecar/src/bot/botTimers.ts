import type { BotRecord } from './botStore.js';

/**
 * When Bot can next deliver without an event to wake it. Queued user messages
 * wait only for `retryAt`; background items wait for it and for `inboxAt`.
 * A deadline with nothing behind it is no reason to wake.
 */
export function nextBotDeadline(
  bot: Pick<BotRecord, 'retryAt' | 'inboxAt' | 'inbox' | 'home'>,
): number | undefined {
  const retryAt = bot.retryAt ?? 0;
  if (bot.home.queued.length > 0) return retryAt;
  if (bot.inbox.length > 0) return Math.max(retryAt, bot.inboxAt ?? 0);
  return undefined;
}

/**
 * One timer at the next deadline in the store, rescheduled after every
 * commit and at boot. Idle, it holds nothing: no deadline means no timer and
 * no model call.
 */
export class BotTimer {
  private handle?: ReturnType<typeof setTimeout>;
  private stopped = false;

  constructor(
    private readonly fire: () => void,
    private readonly now: () => number = Date.now,
  ) {}

  schedule(deadline: number | undefined): void {
    if (this.handle) clearTimeout(this.handle);
    this.handle = undefined;
    if (this.stopped || deadline === undefined) return;
    this.handle = setTimeout(
      () => {
        this.handle = undefined;
        this.fire();
      },
      Math.max(0, deadline - this.now()),
    );
    this.handle.unref();
  }

  /** At shutdown: nothing fires again. */
  stop(): void {
    this.stopped = true;
    this.schedule(undefined);
  }
}
