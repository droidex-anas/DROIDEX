import { useState, type ReactNode } from 'react';
import { PROVIDER_KINDS } from '@droidex/protocol';
import { ModelIcon, providerOf } from '../../components/ModelIcon';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { PROVIDER_MARKS } from '../providers/providerIdentity';
import { HEAT_MIX_PERCENT } from './activityCalendar';
import { formatShare } from './usageFormat';

const SHOWN = 5;

export interface RankedRow {
  id: string;
  name: string;
  mark: ReactNode;
  /** What the rows are ranked and shared by. */
  amount: number;
  amountText: string;
  /** What the reader should know about this row's numbers. */
  note?: string;
}

/** An agent's own mark, from an id or name that starts with its provider. */
export function agentMark(agent: string): ReactNode {
  const provider = PROVIDER_KINDS.find((kind) => agent.toLowerCase().startsWith(kind));
  return <ModelIcon provider={provider ? PROVIDER_MARKS[provider] : 'default'} size={14} />;
}

export function modelMark(model: string): ReactNode {
  return <ModelIcon provider={providerOf(undefined, model)} size={14} />;
}

/** Strongest for the first, so the bar and the list under it read in the same order. */
function shareTone(index: number, color: string): string {
  const mix = HEAT_MIX_PERCENT[Math.max(1, HEAT_MIX_PERCENT.length - 1 - index)];
  return `color-mix(in srgb, ${color} ${String(mix)}%, var(--elevated))`;
}

/** One bar split by share over the list it stands for; pointing at either lights both. */
export function UsageRanking({
  title,
  color,
  rows,
  empty,
}: {
  title: string;
  color: string;
  rows: readonly RankedRow[];
  empty: string;
}) {
  const [all, setAll] = useState(false);
  const [pointed, setPointed] = useState<string | null>(null);
  const total = rows.reduce((sum, row) => sum + row.amount, 0);
  return (
    <div
      className="min-w-0"
      onPointerLeave={() => {
        setPointed(null);
      }}
    >
      <h3 className="text-body text-muted">{title}</h3>
      <div
        aria-hidden="true"
        className="mt-2 flex h-2 gap-1 overflow-hidden rounded-full bg-elevated"
      >
        {rows
          .filter((row) => row.amount > 0)
          .map((row, index) => (
            <span
              key={row.id}
              className={cn(
                'min-w-1 basis-0 transition-all duration-fast ease-smooth-out motion-reduce:transition-none',
                pointed !== null && pointed !== row.id && 'opacity-40',
              )}
              style={{ flexGrow: row.amount / total, background: shareTone(index, color) }}
              onPointerEnter={() => {
                setPointed(row.id);
              }}
            />
          ))}
      </div>
      {rows.length === 0 ? (
        <p className="py-2 text-body text-muted">{empty}</p>
      ) : (
        <ol className="-mx-2 mt-2">
          {(all ? rows : rows.slice(0, SHOWN)).map((row) => (
            <li
              key={row.id}
              className={cn(
                'flex h-control-md items-center gap-2 rounded-md px-2 text-body transition-colors duration-quick',
                pointed === row.id && 'bg-elevated',
              )}
              onPointerEnter={() => {
                setPointed(row.id);
              }}
            >
              <span className="flex size-icon-md shrink-0 items-center justify-center">
                {row.mark}
              </span>
              <span className="min-w-0 flex-1 truncate text-primary" title={row.name}>
                {row.name}
              </span>
              {row.note && <span className="shrink-0 text-caption text-muted">{row.note}</span>}
              <span className="shrink-0 tabular-nums text-muted">{row.amountText}</span>
              {row.amount > 0 && (
                <span className="w-10 shrink-0 text-right tabular-nums text-primary">
                  {formatShare(row.amount, total)}
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
      {rows.length > SHOWN && (
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2.5"
          onClick={() => {
            setAll((shown) => !shown);
          }}
        >
          {all ? 'Show fewer' : `Show all ${String(rows.length)}`}
        </Button>
      )}
    </div>
  );
}
