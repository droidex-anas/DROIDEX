import type { ReactNode } from 'react';
import { formatRelativeTime } from '../../../lib/time';
import { cn } from '../../ui/cn';

const TONE = { plain: 'text-muted', asks: 'text-warning', failed: 'text-danger' };

/** One piece of work in a panel: where it stands, its name, when it last moved and its latest words. */
export function WorkRow({
  mark,
  title,
  runsOn,
  at,
  words,
  tone = 'plain',
  current = false,
  oneLine = false,
  onOpen,
}: {
  mark: ReactNode;
  title: string;
  /** The mark of the agent that does it. */
  runsOn?: ReactNode;
  /** When it last moved, where that says something. */
  at?: number;
  words: string;
  /** Its words want something from you, or say what went wrong. */
  tone?: keyof typeof TONE;
  /** It is what the chat beside the panel shows. */
  current?: boolean;
  /** Its words can come later than the row, and then take no more room than was there. */
  oneLine?: boolean;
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
          {runsOn && <span className="flex shrink-0 self-center">{runsOn}</span>}
          {at !== undefined && (
            <span className="shrink-0 text-caption tabular-nums text-muted">
              {formatRelativeTime(at)}
            </span>
          )}
        </span>
        <span
          className={cn(
            'mt-0.5 text-body',
            oneLine ? 'block truncate' : 'line-clamp-2 text-pretty',
            TONE[tone],
          )}
        >
          {words || '\u00a0'}
        </span>
      </span>
    </button>
  );
}
