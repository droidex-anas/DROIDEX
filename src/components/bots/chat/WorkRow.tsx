import type { ReactNode } from 'react';
import { formatRelativeTime } from '../../../lib/time';
import { cn } from '../../ui/cn';

/** One piece of work in a panel: where it stands, its name, when it last moved and its latest words. */
export function WorkRow({
  mark,
  title,
  at,
  words,
  asks,
  current = false,
  onOpen,
}: {
  mark: ReactNode;
  title: string;
  /** When it last moved, where that says something. */
  at?: number;
  words: string;
  /** Its words want something from you. */
  asks: boolean;
  /** It is what the chat beside the panel shows. */
  current?: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={current || undefined}
      onClick={onOpen}
      className="flex w-full gap-3 rounded-lg px-3 py-2.5 text-left focus-visible:-outline-offset-2 active:bg-active"
    >
      <span className="mt-px flex shrink-0">{mark}</span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-3">
          <span className="min-w-0 flex-1 truncate text-body-strong text-primary">{title}</span>
          {at !== undefined && (
            <span className="shrink-0 text-caption tabular-nums text-muted">
              {formatRelativeTime(at)}
            </span>
          )}
        </span>
        <span
          className={cn(
            'mt-0.5 line-clamp-2 text-pretty text-body',
            asks ? 'text-warning' : 'text-muted',
          )}
        >
          {words}
        </span>
      </span>
    </button>
  );
}
