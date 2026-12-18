import { useState } from 'react';
import { ImageOff } from '@droidex/icons';
import { isDurableAttachmentPath, isSavedToolImagePath } from '../../lib/fileKind';
import { imageSrc, imageThumbSrc, pathBaseName } from '../../lib/localImage';
import { useAttachmentDisplayName } from '../composer/useAttachmentDisplayName';
import { useProseWorkspaceRoot } from '../transcript/ProseFileLink';
import { cn } from '../ui/cn';
import { ImageLightbox } from './ImageLightbox';

/**
 * Pictures shown together, such as the screenshots or image files a tool
 * returned, as one row of thumbnails of the same height. A row longer than the
 * chat scrolls sideways instead of stacking the pictures down the transcript.
 * Each thumbnail opens the full view.
 */
export interface StripPicture {
  reference: string;
  alt?: string;
  title?: string;
}

export function ImageStrip({
  images,
  className,
}: {
  // A bare reference, or one with the words its author gave it.
  images: readonly (string | StripPicture)[];
  className?: string;
}) {
  if (images.length === 0) return null;
  return (
    <div
      className={cn(
        'scrollbar-on-hover scroll-fade-x flex gap-2 overflow-x-auto overscroll-x-contain',
        className,
      )}
    >
      {images.map((image, index) => {
        const picture = typeof image === 'string' ? { reference: image } : image;
        // One result can carry the same picture twice.
        return <StripImage key={`${String(index)}-${picture.reference}`} {...picture} />;
      })}
    </div>
  );
}

function StripImage({ reference, alt, title }: StripPicture) {
  const workspaceRoot = useProseWorkspaceRoot();
  const src = imageSrc(reference, workspaceRoot);
  const thumbSrc = src === null ? null : (imageThumbSrc(reference, 512, workspaceRoot) ?? src);
  // Keyed by src, so a tile handed another picture gets a fresh try.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const name = useImageName(reference);
  // Markdown often carries an empty alt, which names nothing.
  let label = name;
  if (alt?.trim()) label = alt.trim();
  if (src === null || thumbSrc === null || failedSrc === thumbSrc) {
    return (
      <span
        title={`${label} is no longer available`}
        className="flex h-28 w-28 shrink-0 flex-col items-center justify-center gap-1 rounded-xl bg-text/5 px-2 text-muted"
      >
        <ImageOff className="size-icon-lg shrink-0" />
        <span className="max-w-full truncate text-caption">{label}</span>
      </span>
    );
  }
  return (
    <>
      <button
        type="button"
        title={title ?? `View ${label}`}
        onClick={() => {
          setOpen(true);
        }}
        className="block h-28 shrink-0 cursor-zoom-in overflow-hidden rounded-xl bg-text/5 shadow-sm transition-opacity duration-150 ease-out hover:opacity-90"
      >
        <img
          src={thumbSrc}
          alt={label}
          draggable={false}
          loading="lazy"
          decoding="async"
          className="block h-full w-auto min-w-16 max-w-72 object-cover"
          onError={() => {
            setFailedSrc(thumbSrc);
          }}
        />
      </button>
      {open && (
        <ImageLightbox
          src={src}
          label={label}
          onClose={() => {
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

// A name worth showing: an attachment's original file name, a file's own name,
// or plain "Image" for a hash the app named the picture by.
function useImageName(reference: string): string {
  const attachmentName = useAttachmentDisplayName(reference);
  if (isSavedToolImagePath(reference)) return 'Image';
  if (isDurableAttachmentPath(reference)) return attachmentName;
  return pathBaseName(reference) || 'Image';
}
