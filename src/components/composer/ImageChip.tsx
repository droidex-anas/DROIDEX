import { useState, type ReactNode } from 'react';
import { Tooltip } from '../ui/Tooltip';
import { Maximize } from '@droidex/icons';
import { MissingPicture } from '../files/MissingPicture';
import { ChipRemoveButton } from './ChipRemoveButton';

/**
 * An attached image as a picture tile the size of a file card. Clicking it
 * opens the full view; the corner badge removes it in the composer, and the
 * sent message adds its copy action as `corner`. A null `src`, or one that fails
 * to load (a restored file swept from the temp store), shows a named placeholder.
 * A pasted picture has no name, so it is just called an image.
 */
export function ImageChip({
  src,
  name,
  error,
  removeTitle = 'Remove image',
  onOpen,
  onRemove,
  corner,
}: {
  src: string | null;
  name: string | undefined;
  error?: string;
  removeTitle?: string;
  onOpen: () => void;
  onRemove?: () => void;
  corner?: ReactNode;
}) {
  // Keyed by src, so a tile handed another image gets a fresh try.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const hasError = Boolean(error);
  const failed = hasError || src === null || failedSrc === src;
  const label = name ?? 'Image';
  return (
    <Tooltip
      label={error ?? (failed ? `${label} is no longer available` : `View ${name ?? 'image'}`)}
    >
      <span className="group/chip relative block size-32 shrink-0">
        <button
          type="button"
          onClick={onOpen}
          disabled={failed}
          className={`block h-full w-full cursor-zoom-in overflow-hidden rounded-xl shadow-sm disabled:cursor-default ${
            hasError ? 'bg-danger-soft' : 'bg-text/5'
          }`}
        >
          {failed ? (
            <span
              className={`flex h-full w-full flex-col items-center justify-center gap-1.5 px-2 ${
                hasError ? 'text-danger' : 'text-muted'
              }`}
            >
              <MissingPicture className="size-14" />
              <span className="flex max-w-full flex-col text-caption">
                <span className={`truncate ${hasError ? '' : 'text-primary'}`}>{label}</span>
                {!hasError && <span>No longer available</span>}
              </span>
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
            className="pointer-events-none absolute bottom-1.5 right-1.5 flex size-control-sm items-center justify-center rounded-md bg-bg/70 text-primary opacity-0 transition-opacity group-focus-within/chip:opacity-100 group-hover/chip:opacity-100"
          >
            <Maximize className="size-icon-sm" />
          </span>
        )}
        {!failed && corner}
        {onRemove && <ChipRemoveButton title={removeTitle} onRemove={onRemove} />}
      </span>
    </Tooltip>
  );
}
