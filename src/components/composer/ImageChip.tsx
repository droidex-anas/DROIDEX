import { useState, type ReactNode } from 'react';
import { Tooltip } from '../ui/Tooltip';
import { ImageOff, Maximize } from '@droidex/icons';
import { ChipRemoveButton } from './ChipRemoveButton';

/**
 * An attached image as a picture tile the size of a file card. Clicking it
 * opens the full view; the corner badge removes it in the composer, and the
 * sent message adds its copy action as `corner`. A null `src`, or one that fails
 * to load (a restored file swept from the temp store), shows a named placeholder.
 */
export function ImageChip({
  src,
  label,
  onOpen,
  onRemove,
  corner,
}: {
  src: string | null;
  label: string;
  onOpen: () => void;
  onRemove?: () => void;
  corner?: ReactNode;
}) {
  // Keyed by src, so a tile handed another image gets a fresh try.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = src === null || failedSrc === src;
  return (
    <Tooltip label={failed ? `${label} is no longer available` : `View ${label}`}>
      <span className="group relative block h-28 w-36 shrink-0">
        <button
          type="button"
          onClick={onOpen}
          disabled={failed}
          className="block h-full w-full cursor-zoom-in overflow-hidden rounded-xl bg-text/5 shadow-sm disabled:cursor-default"
        >
          {failed ? (
            <span className="flex h-full w-full flex-col items-center justify-center gap-1 px-2 text-muted">
              <ImageOff className="size-icon-lg shrink-0" />
              <span className="max-w-full truncate text-caption">{label}</span>
            </span>
          ) : (
            <img
              src={src}
              alt={label}
              draggable={false}
              className="h-full w-full object-cover"
              onError={() => {
                setFailedSrc(src);
              }}
            />
          )}
        </button>
        {!failed && (
          <span
            aria-hidden
            className="pointer-events-none absolute bottom-1.5 right-1.5 flex size-control-sm items-center justify-center rounded-md bg-bg/70 text-primary opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100"
          >
            <Maximize className="size-icon-sm" />
          </span>
        )}
        {!failed && corner}
        {onRemove && <ChipRemoveButton title="Remove image" onRemove={onRemove} />}
      </span>
    </Tooltip>
  );
}
