import { X } from '@droidex/icons';
import { Tooltip } from '../ui/Tooltip';

// The corner badge that takes a chip off the draft. It appears when its chip,
// the `group/chip` around it, is pointed at or focused, and always shows where
// there is no pointer to hover with. Its hit area reaches past the badge so the
// corner is easy to land on.
export function ChipRemoveButton({ title, onRemove }: { title: string; onRemove: () => void }) {
  return (
    <Tooltip
      label={title}
      className="absolute -right-1.5 -top-1.5 opacity-0 transition-opacity duration-150 ease-out group-focus-within/chip:opacity-100 group-hover/chip:opacity-100 [@media(hover:none)]:opacity-100"
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
        className="relative flex size-5 items-center justify-center rounded-full bg-text text-bg shadow-sm after:absolute after:-inset-1"
        aria-label={title}
      >
        <X className="size-icon-sm" strokeWidth={2.5} />
      </button>
    </Tooltip>
  );
}
