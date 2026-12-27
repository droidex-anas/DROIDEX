import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';
import { useFound } from './found';

interface SectionHeaderProps extends Omit<HTMLAttributes<HTMLDivElement>, 'title'> {
  title: ReactNode;
  /** A short line under the title. */
  description?: ReactNode;
  /** A trailing control or caption, level with the title. */
  action?: ReactNode;
  /** Heads rows in a panel or list: shares the rows' `space-3` inset so the
   *  title sits on their content edge. Without it the header heads a card on a
   *  page and aligns to the card's box. */
  inset?: boolean;
}

// The small heading that names a group of rows or a card
// (components/SectionHeader.md). The description wraps onto its own line
// under the title and action, so the header needs no inner wrapper.
export function SectionHeader({
  title,
  description,
  action,
  inset = false,
  className,
  ...rest
}: SectionHeaderProps) {
  const [ref, found] = useFound(title);
  return (
    <div
      ref={ref}
      {...rest}
      className={cn(
        'flex select-none flex-wrap items-center gap-x-2',
        inset ? 'px-3 pb-1 pt-4' : 'pb-2',
        className,
      )}
    >
      <h2
        className={cn('min-w-0 flex-1 truncate text-label', found ? 'text-primary' : 'text-muted')}
      >
        {title}
      </h2>
      {action}
      {description ? (
        <p className="mt-1 basis-full text-pretty text-body text-muted">{description}</p>
      ) : null}
    </div>
  );
}
