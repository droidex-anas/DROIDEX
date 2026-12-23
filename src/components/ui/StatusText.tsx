import type { ReactNode } from 'react';
import type { IconComponent } from '@droidex/icons';
import { cn } from './cn';

type StatusTone = 'neutral' | 'warning' | 'danger';

const TONE: Record<StatusTone, string> = {
  neutral: 'text-secondary',
  warning: 'text-warning',
  danger: 'text-danger',
};

// The state of something, in a word: Working, Not installed, 3 failing. It is
// plain text because a state is there to be read, and it takes a colour only
// when the person has to act on it. Change this one file to change how every
// state in the app looks.
export function StatusText({
  tone = 'neutral',
  icon: Icon,
  title,
  children,
}: {
  tone?: StatusTone;
  icon?: IconComponent;
  title?: string;
  children: ReactNode;
}) {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-body tabular-nums',
        TONE[tone],
      )}
    >
      {Icon && <Icon className="size-icon-sm shrink-0" aria-hidden="true" />}
      {children}
    </span>
  );
}
