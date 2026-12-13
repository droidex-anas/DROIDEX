import type { UsageMeter } from '@droidex/protocol';

// Early in a window the average rate is mostly its first burst, so no pace is
// read until this share of the window has passed.
const MIN_ELAPSED_SHARE = 0.05;

export type UsagePace =
  | { kind: 'reached' }
  | { kind: 'lasts' }
  | { kind: 'runs_out'; inMs: number };

// Where the window ends up if it keeps the average rate it had since it opened,
// measured when the figure was read: elapsed = length - time to reset then.
// Unknown without a reset time and a length, and in the window's first moments.
export function usagePace(meter: UsageMeter, now: number): UsagePace | undefined {
  const { resetsAt, durationMs } = meter;
  // A window past its reset has emptied; its figure waits for the next read.
  if (resetsAt !== undefined && resetsAt <= now) return undefined;
  if (meter.usedPercent >= 100) return { kind: 'reached' };
  if (resetsAt === undefined || durationMs === undefined) return undefined;
  if (meter.usedPercent <= 0) return { kind: 'lasts' };
  const elapsedMs = durationMs - (resetsAt - meter.updatedAt);
  if (elapsedMs < durationMs * MIN_ELAPSED_SHARE) return undefined;
  const sinceReadMs = now - meter.updatedAt;
  const inMs = Math.max(
    0,
    ((100 - meter.usedPercent) / meter.usedPercent) * elapsedMs - sinceReadMs,
  );
  return inMs < resetsAt - now ? { kind: 'runs_out', inMs } : { kind: 'lasts' };
}

// The composer stays quiet about a window until this much of it is used.
const WARN_ABOVE_PERCENT = 90;

export interface PaceWarning {
  meter: UsageMeter;
  // Unknown without a reset time and a length.
  pace: UsagePace | undefined;
}

// The nearly spent window that runs out soonest at its pace, for the line above
// the composer. A spent window has run out already.
export function paceWarning(meters: readonly UsageMeter[], now: number): PaceWarning | undefined {
  let soonest: PaceWarning | undefined;
  for (const meter of meters) {
    if (meter.usedPercent <= WARN_ABOVE_PERCENT) continue;
    // A window past its reset has emptied; its figure waits for the next read.
    if (meter.resetsAt !== undefined && meter.resetsAt <= now) continue;
    const pace = usagePace(meter, now);
    if (!soonest || runsOutIn(pace) < runsOutIn(soonest.pace)) soonest = { meter, pace };
  }
  return soonest;
}

function runsOutIn(pace: UsagePace | undefined): number {
  if (pace?.kind === 'reached') return 0;
  return pace?.kind === 'runs_out' ? pace.inMs : Infinity;
}
