import type { HTMLAttributes, MouseEvent, ReactNode, Ref } from 'react';
import { ChevronDown } from '@droidex/icons';
import { cn } from './cn';

// One row language for side panels and lists (components/PanelRow.md). Put
// rows in a container with a `px-2` gutter: the row's `px-3` then puts icons,
// labels and headers on the 20px content edge (rules.md, "Alignment").

/** Where every row's highlight is drawn, in a list, a menu or a picker: a layer
 *  1px inside the row's top and bottom, so stacked fills sit 2px apart while the
 *  whole row stays clickable. The focus ring stays inside, where a list's edge
 *  cannot clip it. */
export const ROW_LAYER =
  'relative isolate rounded-md before:absolute before:inset-x-0 before:inset-y-px before:-z-10 before:rounded-md focus-visible:-outline-offset-2';

/** The fill of anything that stands as a row, for rows built by hand because
 *  they hold more than `Row` does: a tint on hover, a full step when selected. */
export function rowFill(active: boolean): string {
  return `${ROW_LAYER} before:transition-colors ${
    active ? 'before:bg-active' : 'hover:before:bg-raised-hover active:before:bg-raised-hover'
  }`;
}

interface RowBaseProps extends Omit<HTMLAttributes<HTMLElement>, 'onClick'> {
  ref?: Ref<HTMLButtonElement>;
  /** A 16px icon. Pass `null` to keep the empty icon column, so labels line up
   *  with rows that have one. */
  icon?: ReactNode;
  label: ReactNode;
  /** Extra label styling for compact numeric readouts. */
  labelClassName?: string;
  /** What the label names, on the trailing side. It truncates; the label does not. */
  value?: ReactNode;
  /** Short trailing meta: a count, a timestamp, a state. */
  meta?: ReactNode;
  /** Anything after the meta, such as a caret. */
  trailing?: ReactNode;
}

// Without an action the row is a readout, not a control, so it has no
// selected or disabled state.
type RowProps = RowBaseProps &
  (
    | {
        onClick: (event: MouseEvent<HTMLButtonElement>) => void;
        active?: boolean;
        disabled?: boolean;
      }
    | { onClick?: undefined; active?: never; disabled?: never }
  );

export function Row({
  ref,
  icon,
  label,
  labelClassName,
  value,
  meta,
  trailing,
  active = false,
  disabled = false,
  onClick,
  className,
  ...rest
}: RowProps) {
  const content = (
    <>
      {icon !== undefined && (
        <span className="flex size-icon-md shrink-0 items-center justify-center text-muted transition-colors group-hover:text-secondary">
          {icon}
        </span>
      )}
      <span
        className={cn(
          'text-body text-primary',
          value === undefined ? 'min-w-0 flex-1 truncate' : 'shrink-0',
          labelClassName,
        )}
      >
        {label}
      </span>
      {value !== undefined && (
        <span className="min-w-0 flex-1 truncate text-right text-body text-muted">{value}</span>
      )}
      {meta !== undefined && (
        <span className="shrink-0 text-caption tabular-nums text-muted">{meta}</span>
      )}
      {trailing}
    </>
  );
  const layout =
    'flex min-h-control-md w-full phone:min-h-control-touch items-center gap-2.5 rounded-md px-3 text-left';
  if (!onClick) {
    return (
      <div {...rest} className={cn(layout, className)}>
        {content}
      </div>
    );
  }
  return (
    <button
      ref={ref}
      type="button"
      disabled={disabled}
      data-active={active || undefined}
      {...rest}
      onClick={onClick}
      className={cn(
        layout,
        'group select-none disabled:cursor-not-allowed disabled:opacity-40',
        (active || !disabled) && rowFill(active),
        className,
      )}
    >
      {content}
    </button>
  );
}

// The disclosure caret expandable rows carry on their trailing edge, so every
// fold rotates and dims identically.
export function RowCaret({ open }: { open: boolean }) {
  return (
    <ChevronDown
      aria-hidden="true"
      className={cn(
        'size-icon-sm shrink-0 text-muted/60 transition-transform duration-150 ease-out',
        open && 'rotate-180',
      )}
    />
  );
}
