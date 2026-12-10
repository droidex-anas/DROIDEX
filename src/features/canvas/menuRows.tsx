// The rows the board's canvas picker and the chat column's attached-chats menu
// are both built from, so the two popovers read as one menu style.

import { Check } from '@droidex/icons';
import { cn } from '../../components/ui/cn';
import { Kbd } from '../../components/ui/Kbd';

/** Wide enough for a canvas or chat name; the width the pane's tool menu uses. */
export const MENU_WIDTH_PX = 248;

export function MenuHeading({ children }: { children: string }) {
  return (
    <div className="truncate px-2.5 pb-1 pt-2 text-caption font-medium text-muted first:pt-1">
      {children}
    </div>
  );
}

export function MenuNote({
  children,
  role,
  className = '',
}: {
  children: string;
  role?: 'status' | 'alert';
  className?: string;
}) {
  return (
    <p
      {...(role ? { role } : {})}
      className={cn(
        'px-2.5 pb-1 text-caption',
        role === 'alert' ? 'text-danger' : 'text-muted',
        className,
      )}
    >
      {children}
    </p>
  );
}

/** One choice of a set, with a line under it saying what it does. */
export function MenuRadioRow({
  label,
  note,
  checked,
  disabled,
  onRun,
}: {
  label: string;
  note: string;
  checked: boolean;
  disabled: boolean;
  onRun: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      disabled={disabled}
      onClick={onRun}
      className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-accent/10 focus-visible:bg-accent/10 focus-visible:outline-none disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent"
    >
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-label font-normal text-primary">{label}</span>
        <span className="text-caption text-muted">{note}</span>
      </span>
      {checked && <Check aria-hidden className="h-3.5 w-3.5 shrink-0 text-accent" />}
    </button>
  );
}

export function MenuRow({
  label,
  hint,
  meta,
  checked = false,
  disabled = false,
  numericLabel = false,
  onRun,
}: {
  label: string;
  /** A keyboard shortcut, shown in a key chip at the row's end. */
  hint?: string;
  /** Short trailing text that is not a key, such as a frame's size. */
  meta?: string;
  checked?: boolean;
  disabled?: boolean;
  /** Tabular figures when the label carries a count. */
  numericLabel?: boolean;
  onRun: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onRun}
      className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left transition-colors hover:bg-accent/10 focus-visible:bg-accent/10 focus-visible:outline-none disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent"
    >
      <span
        className={cn(
          'min-w-0 flex-1 truncate text-label font-normal text-primary',
          numericLabel && 'tabular-nums',
        )}
      >
        {label}
      </span>
      {meta && <span className="shrink-0 text-caption tabular-nums text-muted">{meta}</span>}
      {hint && <Kbd>{hint}</Kbd>}
      {checked && <Check aria-label="Current" className="h-3.5 w-3.5 shrink-0 text-accent" />}
    </button>
  );
}
