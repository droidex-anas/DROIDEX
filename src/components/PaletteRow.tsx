import type { ReactNode, Ref } from 'react';
import { ArrowRight, Spinner } from '@droidex/icons';
import { cn } from './ui/cn';
import { ROW_LAYER } from './ui/Row';

// One result in a palette: a mark, a label with what trails it, and any lines
// under it. The arrow's place is kept on every row, so moving the selection
// never shifts a time or a shortcut.
export default function PaletteRow({
  rowRef,
  icon,
  label,
  trailing,
  selected,
  busy = false,
  disabled = false,
  testId,
  onHover,
  onSelect,
  children,
}: {
  rowRef?: Ref<HTMLButtonElement>;
  icon: ReactNode;
  label: string;
  trailing?: ReactNode;
  selected: boolean;
  busy?: boolean;
  disabled?: boolean;
  testId?: string;
  onHover: () => void;
  onSelect: () => void;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      ref={rowRef}
      disabled={disabled}
      data-testid={testId}
      onMouseMove={onHover}
      onClick={onSelect}
      className={cn(
        // The margin brings the group's heading back with its first row.
        'flex w-full scroll-mt-8 items-start gap-3 px-2.5 py-2 text-left disabled:opacity-50',
        ROW_LAYER,
        selected && 'before:bg-raised-hover',
      )}
    >
      <span className="mt-0.5 flex size-icon-md shrink-0 items-center justify-center text-muted">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-body text-primary">{label}</span>
          {trailing}
        </span>
        {children}
      </span>
      <span className="mt-0.5 flex size-icon-sm shrink-0 items-center justify-center text-accent">
        {busy && <Spinner className="size-icon-sm animate-spin" />}
        {selected && !busy && <ArrowRight className="size-icon-sm" />}
      </span>
    </button>
  );
}

/** A line under a row's label. */
export function PaletteRowDetail({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <span title={title} className="mt-0.5 block truncate text-caption tabular-nums text-muted">
      {children}
    </span>
  );
}
