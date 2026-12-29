import type { ReactNode } from 'react';
import { cn } from './cn';

// How a usage window reads: plain, about to run out at its pace, or a figure
// that could not be refreshed and must not read as current.
export type MeterTone = 'normal' | 'warning' | 'stale';

const FILL: Record<MeterTone, string> = {
  normal: 'bg-secondary',
  warning: 'bg-warning',
  stale: 'bg-muted',
};

/**
 * One usage window: its name and how much is used on a line, what comes next
 * (a reset, a pace) at the line's end, and a 4px bar under it. The text style
 * comes from the host, so the composer and a chat card size it their own way.
 * On a narrow line the name gives way first; the figures stay on one baseline.
 */
export function Meter({
  label,
  usedPercent,
  trailing,
  tone = 'normal',
}: {
  label: string;
  usedPercent: number;
  trailing?: ReactNode;
  tone?: MeterTone;
}) {
  const used = Math.round(usedPercent);
  return (
    <li className="flex min-w-0 flex-col gap-1">
      <div className="flex min-w-0 items-baseline gap-3 tabular-nums">
        <span className="flex min-w-0 flex-1 items-baseline gap-1">
          <span className="truncate text-secondary">{label}</span>
          <span className="shrink-0 text-muted">·</span>
          <span className="shrink-0 text-primary">{used}% used</span>
        </span>
        {trailing && (
          <span className="flex shrink-0 items-baseline gap-1 text-muted">{trailing}</span>
        )}
      </div>
      <MeterBar label={label} usedPercent={usedPercent} tone={tone} className="bg-elevated" />
    </li>
  );
}

/** The bar alone, for a host that writes its own words. The class is the track's tone. */
export function MeterBar({
  label,
  usedPercent,
  tone = 'normal',
  className,
}: {
  label: string;
  usedPercent: number;
  tone?: MeterTone;
  className: string;
}) {
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(usedPercent)}
      className={cn('h-1 w-full overflow-hidden rounded-full', className)}
    >
      <div
        className={`h-full rounded-full ${FILL[tone]}`}
        style={{ width: `${String(Math.min(100, Math.max(0, usedPercent)))}%` }}
      />
    </div>
  );
}
