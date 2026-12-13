import type { ReactNode } from 'react';
import { ChevronRight } from '@droidex/icons';
import { cn } from '../ui/cn';

// The header a collapsible transcript card opens with
// (docs/design-system/components/TranscriptRow.md): a leading chevron, the
// title, meta on the card's trailing edge, and an optional action beside the
// toggle. Everything but the action opens and closes the card.
export function CardHeader({
  open,
  onToggle,
  title,
  quiet = false,
  meta,
  action,
}: {
  open: boolean;
  onToggle: () => void;
  /** What the card holds, such as a spec's name. */
  title: ReactNode;
  /** A fixed name ("Changes") rather than content: set a step quieter. */
  quiet?: boolean;
  /** Counts and totals, in caption. */
  meta?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex items-center">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex min-w-0 flex-1 items-center gap-2 self-stretch px-3 py-2 text-left transition-colors hover:bg-elevated/40 touch-target"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'size-icon-sm shrink-0 text-muted transition-transform duration-200 motion-reduce:transition-none',
            open && 'rotate-90',
          )}
        />
        <span
          className={cn(
            'min-w-0 truncate text-body-strong',
            quiet ? 'text-secondary' : 'text-primary',
          )}
        >
          {title}
        </span>
        {meta != null && (
          <span className="ml-auto flex shrink-0 items-center gap-2.5 text-caption tabular-nums text-muted">
            {meta}
          </span>
        )}
      </button>
      {action != null && <div className="flex shrink-0 py-2 pr-3">{action}</div>}
    </div>
  );
}
