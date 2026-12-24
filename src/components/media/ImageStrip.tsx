import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ImageOff } from '@droidex/icons';
import { imageSrc, imageThumbSrc } from '../../lib/localImage';
import { prefersReducedMotion } from '../../lib/motion';
import { usePictureName } from '../composer/useAttachmentDisplayName';
import { useProseWorkspaceRoot } from '../transcript/ProseFileLink';
import { cn } from '../ui/cn';
import { ImageLightbox } from './ImageLightbox';
import type { ViewerPages } from './viewerChrome';

export interface StripPicture {
  reference: string;
  alt?: string;
  title?: string;
  // Holds the picture's place while there is none, such as one being made.
  placeholder?: ReactNode;
}

const TILE_HEIGHT = { sm: 'h-24', lg: 'h-40' } as const;
const SQUARE_TILE = { sm: 'size-24', lg: 'size-40' } as const;
type StripSize = keyof typeof TILE_HEIGHT;

/**
 * Pictures shown together, such as the images of one message or the screenshots
 * a tool returned, as one row of thumbnails of the same height. A row longer
 * than the chat scrolls sideways instead of stacking the pictures down the
 * transcript. The row is one tab stop with the arrow keys moving along it, and
 * any thumbnail, or the count on the corner, opens the full view on all of them.
 */
export function ImageStrip({
  images,
  size = 'sm',
  className,
}: {
  // A bare reference, or one with the words its author gave it.
  images: readonly (string | StripPicture)[];
  // Large for pictures that are the answer itself, small for ones beside it.
  size?: StripSize;
  className?: string;
}) {
  const workspaceRoot = useProseWorkspaceRoot();
  const rowRef = useRef<HTMLDivElement>(null);
  // The thumbnail Tab lands on, and the picture the viewer opens at.
  const [current, setCurrent] = useState(0);
  const [viewing, setViewing] = useState(false);

  const pictures = images.map((image) => {
    const picture = typeof image === 'string' ? { reference: image } : image;
    const src = picture.placeholder ? null : imageSrc(picture.reference, workspaceRoot);
    return { ...picture, src };
  });
  const viewable = pictures.filter(
    (picture): picture is typeof picture & { src: string } => picture.src !== null,
  );
  const currentIndex = Math.min(current, viewable.length - 1);

  const show = (index: number) => {
    setCurrent(index);
    const thumb = rowRef.current?.querySelectorAll('button')[index];
    thumb?.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
    return thumb;
  };

  // The viewer hands focus back to what opened it; by then another picture may
  // be the one on screen, so the row takes it from there.
  useEffect(() => {
    if (!viewing) return;
    const row = rowRef.current;
    return () => {
      row?.querySelector<HTMLElement>('button[tabindex="0"]')?.focus({ preventScroll: true });
    };
  }, [viewing]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const last = viewable.length - 1;
    const target: Partial<Record<string, number>> = {
      ArrowLeft: Math.max(0, currentIndex - 1),
      ArrowRight: Math.min(last, currentIndex + 1),
      Home: 0,
      End: last,
    };
    const index = target[event.key];
    if (index === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    show(index)?.focus({ preventScroll: true });
  };

  if (pictures.length === 0) return null;
  return (
    <div className={cn('relative w-fit max-w-full', className)}>
      {/* The padding keeps the focus ring and the shadows clear of the clip. */}
      <div
        ref={rowRef}
        role="group"
        aria-label={pictures.length === 1 ? 'Image' : `${String(pictures.length)} images`}
        onKeyDown={onKeyDown}
        className="no-scrollbar scroll-fade-x -m-1 flex gap-2 overflow-x-auto overscroll-x-contain p-1"
      >
        {pictures.map((picture, at) => {
          const index = viewable.findIndex((entry) => entry === picture);
          return (
            <StripImage
              // One result can carry the same picture twice.
              key={`${String(at)}-${picture.reference}`}
              picture={picture}
              size={size}
              position={
                viewable.length > 1 ? `, ${String(index + 1)} of ${String(viewable.length)}` : ''
              }
              isTabStop={index === currentIndex}
              onOpen={() => {
                setCurrent(index);
                setViewing(true);
              }}
            />
          );
        })}
      </div>
      {viewable.length > 1 && (
        <button
          type="button"
          title={`View all ${String(viewable.length)} images`}
          onClick={() => {
            setViewing(true);
          }}
          className="absolute bottom-1.5 right-1.5 flex h-control-sm items-center rounded-full bg-bg/70 px-2 text-caption tabular-nums text-primary shadow-sm frosted transition-colors duration-150 ease-out hover:bg-bg/90"
        >
          {viewable.length} images
        </button>
      )}
      {viewing && currentIndex >= 0 && (
        <StripLightbox
          picture={viewable[currentIndex]}
          pages={
            viewable.length > 1
              ? {
                  srcs: viewable.map((picture) => picture.src),
                  index: currentIndex,
                  onShow: show,
                }
              : undefined
          }
          onClose={() => {
            setViewing(false);
          }}
        />
      )}
    </div>
  );
}

function StripImage({
  picture,
  size,
  position,
  isTabStop,
  onOpen,
}: {
  picture: StripPicture & { src: string | null };
  size: StripSize;
  // Tells pictures without a name of their own apart when read aloud.
  position: string;
  isTabStop: boolean;
  onOpen: () => void;
}) {
  const { reference, title, src } = picture;
  const workspaceRoot = useProseWorkspaceRoot();
  const thumbSrc = src === null ? null : (imageThumbSrc(reference, 512, workspaceRoot) ?? src);
  // Keyed by src, so a tile handed another picture gets a fresh try.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const name = useStripPictureName(picture);
  const label = name ?? 'Image';
  const action = `View ${name ?? 'image'}`;
  if (picture.placeholder) {
    return (
      <span
        title={label}
        className={`block shrink-0 overflow-hidden rounded-lg bg-elevated ${SQUARE_TILE[size]}`}
      >
        {picture.placeholder}
      </span>
    );
  }
  if (thumbSrc === null) return <MissingImage label={label} size={size} />;
  return (
    <button
      type="button"
      tabIndex={isTabStop ? 0 : -1}
      title={title ?? action}
      aria-label={`${action}${position}`}
      onClick={onOpen}
      className={`block shrink-0 cursor-zoom-in overflow-hidden rounded-lg bg-text/5 shadow-sm transition-opacity duration-150 ease-out hover:opacity-90 ${TILE_HEIGHT[size]}`}
    >
      {failedSrc === thumbSrc ? (
        <MissingImage label={label} size={size} />
      ) : (
        <img
          src={thumbSrc}
          alt={label}
          draggable={false}
          loading="lazy"
          decoding="async"
          className={`block h-full w-auto min-w-16 object-cover ${size === 'lg' ? 'max-w-80' : 'max-w-60'}`}
          onError={() => {
            setFailedSrc(thumbSrc);
          }}
        />
      )}
    </button>
  );
}

function MissingImage({ label, size }: { label: string; size: StripSize }) {
  return (
    <span
      title={`${label} is no longer available`}
      className={`flex shrink-0 flex-col items-center justify-center gap-1 rounded-lg bg-text/5 px-2 text-muted ${SQUARE_TILE[size]}`}
    >
      <ImageOff className="size-icon-md shrink-0" />
      <span className="max-w-full truncate text-caption">{label}</span>
    </span>
  );
}

function StripLightbox({
  picture,
  pages,
  onClose,
}: {
  picture: StripPicture & { src: string };
  pages?: ViewerPages;
  onClose: () => void;
}) {
  const label = useStripPictureName(picture) ?? 'Image';
  return <ImageLightbox src={picture.src} label={label} pages={pages} onClose={onClose} />;
}

// What the author called it, else its file's own name. Markdown often carries an
// empty alt, which names nothing.
function useStripPictureName({ reference, alt }: StripPicture): string | undefined {
  const name = usePictureName(reference);
  const words = alt?.trim();
  if (words) return words;
  return name;
}
