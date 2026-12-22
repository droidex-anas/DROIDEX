import type { BotRecord } from './botStore.js';

/**
 * When Bot can next deliver without an event to wake it. Queued user messages
 * wait only for `retryAt`; background items wait for it and for `inboxAt`.
 * A deadline with nothing behind it is no reason to wake.
 */
export function nextBotDeadline(
  bot: Pick<BotRecord, 'retryAt' | 'inboxAt' | 'inbox' | 'home'> & {
    watches?: BotRecord['watches'];
  },
): number | undefined {
  const deadlines: number[] = [];
  const retryAt = bot.retryAt ?? 0;
  if (bot.home.queued.length > 0) deadlines.push(retryAt);
  else if (bot.inbox.length > 0) deadlines.push(Math.max(retryAt, bot.inboxAt ?? 0));
  for (const watch of bot.watches ?? []) {
    if (watch.state !== 'active') continue;
    if (watch.kind === 'time') deadlines.push(Math.min(watch.at, watch.until));
    else deadlines.push(watch.until);
  }
  return deadlines.length > 0 ? Math.min(...deadlines) : undefined;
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
    private readonly now: () => number = () => Date.now(),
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
