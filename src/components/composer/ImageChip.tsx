import { useState, type ReactNode } from 'react';
import { Tooltip } from '../ui/Tooltip';
import { Picture, Maximize } from '@droidex/icons';
import { AttachmentCard } from './AttachmentCard';
import { ChipRemoveButton } from './ChipRemoveButton';

/**
 * An attached image as a picture tile the size of a file card. Clicking it
 * opens the full view; the corner badge removes it in the composer, and the
 * sent message adds its copy action as `corner`. A null `src`, or one that fails
 * to load (a restored file swept from the temp store), is a file card without a
 * preview.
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
  const label = name ?? 'Image';
  if (error !== undefined || src === null || failedSrc === src)
    return (
      <AttachmentCard
        name={label}
        icon={Picture}
        preview={<Picture className={`size-control-md ${error ? 'text-danger' : 'text-muted'}`} />}
        title={error ?? `${label} is no longer available`}
        removeTitle={removeTitle}
        onRemove={onRemove}
      />
    );
  return (
    <Tooltip label={`View ${name ?? 'image'}`}>
      <span className="group/chip relative block size-32 shrink-0">
        <button
          type="button"
          onClick={onOpen}
          className="block h-full w-full cursor-zoom-in overflow-hidden rounded-xl bg-text/5 shadow-sm"
        >
          <img
            src={src}
            alt={label}
            draggable={false}
            className="h-full w-full object-cover"
            onError={() => {
              setFailedSrc(src);
            }}
          />
        </button>
        <span
          aria-hidden
          className="pointer-events-none absolute bottom-1.5 right-1.5 flex size-control-sm items-center justify-center rounded-md bg-bg/70 text-primary opacity-0 transition-opacity group-focus-within/chip:opacity-100 group-hover/chip:opacity-100"
        >
          <Maximize className="size-icon-sm" />
        </span>
        {corner}
        {onRemove && <ChipRemoveButton title={removeTitle} onRemove={onRemove} />}
      </span>
    </Tooltip>
  );
}
