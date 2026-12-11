import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

interface PanelHeaderProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  /** The pane's name; it truncates. Leave it out when a control leads instead. */
  title?: ReactNode;
  /** A mark before the title, or a control that names the pane, such as the review scope. */
  leading?: ReactNode;
  /** Trailing actions, which end on the pane's edge. */
  children?: ReactNode;
}

// The title row every tool pane and the context panel open with
// (components/PanelHeader.md): one 36px row, the height of the tab strip
// above it, so the panes line up wherever they sit.
export function PanelHeader({ title, leading, className, children, ...rest }: PanelHeaderProps) {
  return (
    <header
      {...rest}
      className={cn('flex h-9 shrink-0 select-none items-center gap-1.5 pl-3 pr-1.5', className)}
    >
      {leading}
      {title == null ? (
        <span className="flex-1" />
      ) : (
        <h1 className="min-w-0 flex-1 truncate text-body-strong text-primary">{title}</h1>
      )}
      {children}
    </header>
  );
}
