import type { ReactNode } from 'react';
import { cn } from '../ui/cn';

const RADIUS = 14.5;
const AROUND = 2 * Math.PI * RADIUS;

/** How much of a plan is used, as a ring around whose plan it is. Empty while that is unknown. */
export function UsageRing({
  used = 0,
  atLine = false,
  className,
  children,
}: {
  used?: number;
  /** Used up to the line you set. */
  atLine?: boolean;
  className: string;
  children: ReactNode;
}) {
  const part = Math.min(100, Math.max(0, used)) / 100;
  return (
    <span className={cn('relative flex shrink-0 items-center justify-center', className)}>
      <svg
        viewBox="0 0 32 32"
        fill="none"
        strokeWidth={2.5}
        aria-hidden
        className="absolute inset-0"
      >
        <circle cx={16} cy={16} r={RADIUS} className="stroke-active" />
        {part > 0 && (
          <circle
            cx={16}
            cy={16}
            r={RADIUS}
            strokeLinecap="round"
            strokeDasharray={`${String(part * AROUND)} ${String(AROUND)}`}
            transform="rotate(-90 16 16)"
            className={atLine ? 'stroke-warning' : 'stroke-secondary'}
          />
        )}
      </svg>
      {children}
    </span>
  );
}
