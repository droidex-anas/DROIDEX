import type { ReactNode } from 'react';
import { X } from '@droidex/icons';
import { Button } from './Button';

/** Something to know about a pane's content, said over it so that it keeps its place and size. */
export function Notice({
  problem = false,
  action,
  onDismiss,
  children,
}: {
  /** Read out at once, for something that went wrong. */
  problem?: boolean;
  action?: { label: string; onClick: () => void };
  onDismiss?: () => void;
  children: ReactNode;
}) {
  return (
    <div
      role={problem ? 'alert' : 'status'}
      className="pointer-events-auto flex max-w-full items-center gap-1 rounded-lg bg-raised py-2 pl-4 pr-2 text-body text-secondary shadow-lg"
    >
      <span className="mr-2 line-clamp-3 min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</span>
      {action && (
        <Button size="sm" onClick={action.onClick}>
          {action.label}
        </Button>
      )}
      {onDismiss && (
        <Button variant="ghost" size="sm" icon={X} aria-label="Dismiss" onClick={onDismiss} />
      )}
    </div>
  );
}
