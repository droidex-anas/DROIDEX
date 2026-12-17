import { X } from '@droidex/icons';
import { Tooltip } from '../ui/Tooltip';

// The corner badge that takes a staged chip off the draft. Its hit area reaches
// a little past the 16px badge so the corner is easy to land on.
export function ChipRemoveButton({ title, onRemove }: { title: string; onRemove: () => void }) {
  return (
    <Tooltip label={title} className="absolute -right-1.5 -top-1.5">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
        className="relative flex size-4 items-center justify-center rounded-full bg-raised text-muted shadow-sm transition-colors after:absolute after:-inset-0.5 hover:text-primary"
        aria-label={title}
      >
        <X className="size-2.5" strokeWidth={3} />
      </button>
    </Tooltip>
  );
}
