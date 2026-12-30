import type { ReactNode } from 'react';
import { cn } from '../ui/cn';

/**
 * How much is used, as a ring: around whose plan it is, or bolder with nothing
 * inside. Empty while that is unknown.
 */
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
  children?: ReactNode;
}) {
  const part = Math.min(100, Math.max(0, used)) / 100;
  const stroke = children ? 2.5 : 4.5;
  const radius = 16 - stroke / 2;
  const around = 2 * Math.PI * radius;
  return (
    <span className={cn('relative flex shrink-0 items-center justify-center', className)}>
      <svg
        viewBox="0 0 32 32"
        fill="none"
        strokeWidth={stroke}
        aria-hidden
        className="absolute inset-0"
      >
        <circle cx={16} cy={16} r={radius} className="stroke-active" />
        {part > 0 && (
          <circle
            cx={16}
            cy={16}
            r={radius}
            strokeLinecap="round"
            strokeDasharray={`${String(part * around)} ${String(around)}`}
            transform="rotate(-90 16 16)"
            className={atLine ? 'stroke-warning' : 'stroke-secondary'}
          />
        )}
      </svg>
      {children}
    </span>
  );
}
