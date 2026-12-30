import type { BotRecord } from './botStore.js';
import { standstillDeadlines } from './childSupervision.js';
import { heldUntil } from './homeHolds.js';
import { newsForHome, newsForOwners } from './homeNews.js';

/**
 * When Bot can next deliver without an event to wake it. Queued user messages
 * wait only for the hold on everything; background items wait for both.
 * A paused Bot hears only the user, and the rest once they resume it. A
 * deadline with nothing behind it is no reason to wake.
 */
export function nextBotDeadline(bot: Readonly<BotRecord>): number | undefined {
  const { home, paused, watches } = bot;
  const retryAt = heldUntil(bot, 'all');
  if (paused) return home.queued.length > 0 ? retryAt : undefined;
  const deadlines = standstillDeadlines(bot);
  if (newsForOwners(bot).size > 0) deadlines.push(0);
  if (home.queued.length > 0) deadlines.push(retryAt);
  else if (newsForHome(bot).length > 0)
    deadlines.push(Math.max(retryAt, heldUntil(bot, 'updates')));
  for (const watch of watches) {
    if (watch.state === 'active') deadlines.push(watch.kind === 'time' ? watch.at : watch.until);
  }
  return deadlines.length > 0 ? Math.min(...deadlines) : undefined;
}

/** The longest wait a Node timer holds. It fires at once when asked for more. */
const MAX_WAIT_MS = 2 ** 31 - 1;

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
    const wait = Math.max(0, deadline - this.now());
    this.handle = setTimeout(
      () => {
        this.handle = undefined;
        // The wait was cut to what a timer holds, or the clock was set back meanwhile.
        if (this.now() < deadline) this.schedule(deadline);
        else this.fire();
      },
      Math.min(wait, MAX_WAIT_MS),
    );
    this.handle.unref();
  }

  /** At shutdown: nothing fires again. */
  stop(): void {
    this.stopped = true;
    this.schedule(undefined);
  }
}
