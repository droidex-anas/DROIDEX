import type { BotRecord } from './botStore.js';

/** The earliest time Bot must act without an event to wake it. Later deadlines join here. */
export function nextBotDeadline(bot: Pick<BotRecord, 'retryAt' | 'inboxAt'>): number | undefined {
  const deadlines = [bot.retryAt, bot.inboxAt].filter((at) => at !== undefined);
  return deadlines.length > 0 ? Math.min(...deadlines) : undefined;
}

/**
 * One timer at the earliest deadline in the store, rescheduled after every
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
