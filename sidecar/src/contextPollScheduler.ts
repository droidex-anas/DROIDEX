const CONTEXT_POLL_ACTIVE_MS = 2_500;
const CONTEXT_POLL_BACKGROUND_MS = 10_000;
const CONTEXT_POLL_INACTIVE_MS = 60_000;

export type BackgroundWorkTier = 'interactive' | 'hidden' | 'low-power';

export interface ContextPollCadenceInput {
  tier: BackgroundWorkTier;
  isChild: boolean;
  // Whether the session's chat is on screen, in any tile.
  isOnScreen: boolean;
}

export function contextPollIntervalMs(input: ContextPollCadenceInput): number {
  if (input.tier !== 'interactive') return 0;
  if (!input.isOnScreen) return CONTEXT_POLL_INACTIVE_MS;
  if (input.isChild) return CONTEXT_POLL_BACKGROUND_MS;
  return CONTEXT_POLL_ACTIVE_MS;
}

export interface ContextPollerCounts {
  total: number;
  active: number;
}

export interface ContextPollHostOptions<T extends { session: object }> {
  cadenceFor: (target: T) => number;
  poll: (target: T) => void;
}

interface ContextPollerRecord<T extends { session: object }> {
  timer: ReturnType<typeof setInterval> | null;
  session: T['session'];
  target: T;
  intervalMs: number;
}

export class ContextPollHost<T extends { session: object }> {
  private readonly pollers = new Map<string, ContextPollerRecord<T>>();

  constructor(private readonly options: ContextPollHostOptions<T>) {}

  start(key: string, target: T): boolean {
    if (this.pollers.has(key)) return false;
    const intervalMs = this.options.cadenceFor(target);
    const record: ContextPollerRecord<T> = {
      timer: null,
      session: target.session,
      target,
      intervalMs,
    };
    this.pollers.set(key, record);
    this.arm(record);
    this.options.poll(target);
    return true;
  }

  stop(key: string, session?: T['session']): boolean {
    const poller = this.pollers.get(key);
    if (!poller) return false;
    if (session !== undefined && poller.session !== session) return false;
    this.disarm(poller);
    this.pollers.delete(key);
    return true;
  }

  reschedule(): void {
    for (const poller of this.pollers.values()) {
      const intervalMs = this.options.cadenceFor(poller.target);
      if (poller.intervalMs === intervalMs && (intervalMs === 0) === (poller.timer === null)) {
        continue;
      }
      this.disarm(poller);
      poller.intervalMs = intervalMs;
      this.arm(poller);
      if (intervalMs > 0) this.options.poll(poller.target);
    }
  }

  clearAll(): void {
    for (const poller of this.pollers.values()) this.disarm(poller);
    this.pollers.clear();
  }

  counts(): ContextPollerCounts {
    let active = 0;
    for (const poller of this.pollers.values()) {
      if (poller.timer) active += 1;
    }
    return {
      total: this.pollers.size,
      active,
    };
  }

  private arm(poller: ContextPollerRecord<T>): void {
    if (poller.intervalMs <= 0) return;
    poller.timer = setInterval(() => {
      this.options.poll(poller.target);
    }, poller.intervalMs);
  }

  private disarm(poller: ContextPollerRecord<T>): void {
    if (!poller.timer) return;
    clearInterval(poller.timer);
    poller.timer = null;
  }
}
