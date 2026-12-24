import { CircleCheckFilled } from '@droidex/icons';
import { cn } from './cn';

/** The one mark of what is picked, a tick in a small blue disc. Never a bare tick. */
export function PickedMark({ label, className }: { label?: string; className?: string }) {
  return (
    <CircleCheckFilled
      aria-label={label}
      className={cn('size-icon-sm shrink-0 text-link', className)}
    />
  );
}
