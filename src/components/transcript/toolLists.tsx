import { useState, type ReactNode } from 'react';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';
import {
  recordLine,
  statusTone,
  type Fields,
  type RecordLine,
  type StatusTone,
} from './toolValues';

export const LIST_ITEMS_SHOWN = 8;
// Each "Show more" mounts at most this many more, so a huge list stays bounded.
const LIST_ITEMS_PER_REVEAL = 25;

// A long list shows its first items and reveals the rest a batch at a time,
// never cut off. The control stays where it is, so keyboard focus stays on it:
// it shows more while any remain, then folds the list back.
export function RevealMore({
  total,
  count,
  setCount,
  initialCount = LIST_ITEMS_SHOWN,
}: {
  total: number;
  count: number;
  setCount: (count: number) => void;
  initialCount?: number;
}) {
  if (total <= initialCount) return null;
  const rest = Math.max(0, total - count);
  return (
    <Button
      variant="ghost"
      size="sm"
      labelClassName="tabular-nums"
      onClick={() => {
        setCount(rest > 0 ? count + LIST_ITEMS_PER_REVEAL : initialCount);
      }}
    >
      {rest === 0 && 'Show fewer'}
      {rest > 0 && rest <= LIST_ITEMS_PER_REVEAL && `Show ${String(rest)} more`}
      {rest > LIST_ITEMS_PER_REVEAL &&
        `Show ${String(LIST_ITEMS_PER_REVEAL)} more · ${String(rest)} left`}
    </Button>
  );
}

// Monochrome: the word beside the dot names the state, the dot only helps a
// scan. Work in progress is solid, a state that wants a look is an open ring.
const DOT_TONE: Record<StatusTone, string> = {
  active: 'bg-primary',
  attention: 'ring-1 ring-inset ring-secondary',
  quiet: 'bg-muted/40',
};

/** A list of like records, one line each: a status dot, the name, and quiet
 *  meta. Ids, full paths and exact times are in each line's hover, and a line
 *  opens onto every field of its record. */
export function RecordList({
  records,
  detail,
}: {
  records: Fields[];
  /** Every field of one record, for an opened line. */
  detail: (record: Fields) => ReactNode;
}) {
  const [count, setCount] = useState(LIST_ITEMS_SHOWN);
  const now = Date.now();
  const shown = records.slice(0, count);
  const lines = shown.map((record) => recordLine(record, now));
  const dots = lines.some((line) => line.status);
  return (
    <div className="space-y-1">
      <ul className="space-y-1.5">
        {lines.map((line, index) => (
          <RecordRow key={String(index)} line={line} dots={dots}>
            {detail(shown[index])}
          </RecordRow>
        ))}
      </ul>
      <RevealMore total={records.length} count={count} setCount={setCount} />
    </div>
  );
}

function RecordRow({
  line,
  dots,
  children,
}: {
  line: RecordLine;
  dots: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <li title={line.details}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => {
          setOpen((o) => !o);
        }}
        className="flex w-full min-w-0 items-center gap-2.5 text-left text-body"
      >
        {dots && (
          <span
            aria-hidden="true"
            className={cn(
              'size-1.5 shrink-0 rounded-full',
              line.status ? DOT_TONE[statusTone(line.status)] : 'bg-transparent',
            )}
          />
        )}
        <span className="min-w-0 flex-1 truncate text-primary">{line.title}</span>
        <span className="min-w-0 truncate text-caption text-muted tabular-nums">
          {[line.status, ...line.meta].filter(Boolean).join(' · ')}
        </span>
      </button>
      {open && <div className={cn('mb-2 mt-1.5', dots ? 'pl-4' : 'pl-3')}>{children}</div>}
    </li>
  );
}
