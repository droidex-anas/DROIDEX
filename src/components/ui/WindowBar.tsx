import type { ReactNode } from 'react';
import { cn } from './cn';

// The window's top row over a full view: the drag strip, level with the
// sidebar's wordmark and toggle. A page leaves it empty; a view with its own
// controls puts them here, `lead` px in when the window controls stand beside it.
export function WindowBar({
  lead = null,
  className,
  children,
}: {
  lead?: number | null;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div
      data-electron-drag-region
      style={lead === null ? undefined : { paddingLeft: lead }}
      className={cn('flex h-9 shrink-0 select-none items-center gap-2 px-4', className)}
    >
      {children}
    </div>
  );
}
