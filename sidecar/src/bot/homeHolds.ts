import type { BotSnapshot } from '@droidex/protocol';
import type { BotRecord } from './botStore.js';

// What Home is not given yet: `all` holds even the user's messages, as while
// its account is signed out; `updates` holds only what is not from the user,
// as while its account is at the usage line. Each ends at its own time.

type Held = keyof BotRecord['holds'];

/** Holds until the later of this time and one already set, for the reason of that one. */
export function holdHome(
  { holds }: BotRecord,
  what: Held,
  { until, reason }: { until: number; reason?: string },
): void {
  if ((holds[what]?.until ?? 0) < until) holds[what] = { until, ...(reason && { reason }) };
}

export function releaseHome({ holds }: BotRecord, what: Held): void {
  if (what === 'all') delete holds.all;
  else delete holds.updates;
}

export function heldUntil({ holds }: Pick<BotRecord, 'holds'>, what: Held): number {
  return holds[what]?.until ?? 0;
}

/** The hold the user is shown. One without a reason is over before they would read it. */
export function shownHold({ holds }: BotRecord): BotSnapshot['home']['waiting'] {
  for (const what of ['all', 'updates'] as const) {
    const hold = holds[what];
    if (hold?.reason) return { what, reason: hold.reason, until: hold.until };
  }
  return undefined;
}
