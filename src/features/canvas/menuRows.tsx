// The rows of the canvas popovers that mix a list with fields of their own (the
// frame size picker, the design system picker), where a Menu's type-ahead would
// take the typing.

import { Check } from '@droidex/icons';
import { cn } from '../../components/ui/cn';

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

export function MenuRow({
  label,
  meta,
  checked = false,
  onRun,
}: {
  label: string;
  /** Short trailing text, such as a frame's size. */
  meta?: string;
  checked?: boolean;
  onRun: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onRun}
      className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 text-left transition-colors hover:bg-accent/10 focus-visible:bg-accent/10 focus-visible:outline-none"
    >
      <span className="min-w-0 flex-1 truncate text-label font-normal text-primary">{label}</span>
      {meta && <span className="shrink-0 text-caption tabular-nums text-muted">{meta}</span>}
      {checked && <Check aria-label="Current" className="h-3.5 w-3.5 shrink-0 text-accent" />}
    </button>
  );
}
