import type { HTMLAttributes, ReactNode, Ref } from 'react';
import type { IconComponent } from '@droidex/icons';
import { cn } from './cn';

type BadgeTone = 'neutral' | 'success' | 'warning' | 'danger' | 'accent' | 'violet';

const TONE: Record<BadgeTone, string> = {
  neutral: 'bg-elevated text-secondary',
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft text-danger',
  accent: 'bg-accent/15 text-accent',
  violet: 'bg-presence-violet/15 text-presence-violet',
};

interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  ref?: Ref<HTMLSpanElement>;
  tone?: BadgeTone;
  /** A 12px icon, for the states people scan for. */
  icon?: IconComponent;
  /** Always a word: colour never carries the state alone. */
  children: ReactNode;
}

export function Badge({
  ref,
  tone = 'neutral',
  icon: Icon,
  className,
  children,
  ...rest
}: BadgeProps) {
  return (
    <span
      ref={ref}
      {...rest}
      className={cn(
        'inline-flex min-h-5 shrink-0 select-none items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-caption font-medium',
        TONE[tone],
        className,
      )}
    >
      {Icon && <Icon className="size-3 shrink-0" aria-hidden="true" />}
      {children}
    </span>
  );
}

type CountBadgeTone = 'subtle' | 'recessed' | 'active' | 'warning' | 'unread';
type CountBadgeSize = 'sm' | 'md';

const COUNT_TONE: Record<CountBadgeTone, string> = {
  subtle: 'bg-elevated text-secondary',
  recessed: 'bg-surface text-muted',
  active: 'bg-surface text-primary',
  // Things that wait on the user. An amber number on the recessed chip, which
  // keeps it readable on a hovered or selected row too.
  warning: 'bg-surface text-warning',
  // Messages you haven't read, like a phone's badge.
  unread: 'bg-presence-blue text-on-presence',
};

const COUNT_SIZE: Record<CountBadgeSize, string> = {
  sm: 'min-h-4 min-w-4 px-1',
  md: 'min-h-5 min-w-5 px-1.5',
};

interface CountBadgeProps extends HTMLAttributes<HTMLSpanElement> {
  ref?: Ref<HTMLSpanElement>;
  tone?: CountBadgeTone;
  size?: CountBadgeSize;
  children: ReactNode;
}

/** Symmetrical numeric chip for section headers, filter tabs, and collapsed groups. */
export function CountBadge({
  ref,
  tone = 'subtle',
  size = 'md',
  className,
  style,
  children,
  ...rest
}: CountBadgeProps) {
  return (
    <span
      ref={ref}
      {...rest}
      style={
        size === 'sm' ? { minWidth: 'max(1rem, var(--line-height-caption))', ...style } : style
      }
      className={cn(
        'inline-flex shrink-0 select-none items-center justify-center rounded-full text-caption font-medium tabular-nums',
        COUNT_SIZE[size],
        COUNT_TONE[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
