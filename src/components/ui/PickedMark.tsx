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

/** The mark's column in a list to pick several from: an empty disc until picked. */
export function PickMark({ picked }: { picked: boolean }) {
  return (
    <span aria-hidden="true" className="flex size-icon-md shrink-0 items-center justify-center">
      {picked ? <PickedMark /> : <span className="size-icon-sm rounded-full bg-text/10" />}
    </span>
  );
}
