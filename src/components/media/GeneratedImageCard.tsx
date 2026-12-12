import { useState } from 'react';
import type { TranscriptEvent } from '@droidex/protocol';
import { imageSrc, imageThumbSrc } from '../../lib/localImage';
import { toolArgString } from '../../lib/tools';
import { CopyImageButton } from './CopyImageButton';
import { ImageLightbox } from './ImageLightbox';

/**
 * An image the agent generated, as one square card in the assistant's column.
 * The card is the same size and shape in all three states, so the transcript
 * does not move when the image lands: while it is being made the square carries
 * a dot grid that brightens along a slow diagonal, and afterwards it carries the
 * image itself. A run that produced no image keeps the square and says why.
 */
export function GeneratedImageCard({
  event,
  output,
  running = false,
}: {
  event: TranscriptEvent;
  // The saved image's path, or the reason there is none. A provider failure and
  // a result that is not a loadable image both read as the line to show.
  output?: string;
  running?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // Keyed by src: a card that failed to load one file must not stay failed when
  // a later render points it at another.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [failedThumbSrc, setFailedThumbSrc] = useState<string | null>(null);
  const prompt = toolArgString(event.toolArgs, 'prompt') ?? '';
  const text = output?.trim() ?? '';
  const src = running ? null : imageSrc(text);
  const thumbSrc = src === null ? null : imageThumbSrc(text, 768);
  let displaySrc: string | null = null;
  if (src !== null) {
    displaySrc = thumbSrc === null || thumbSrc === failedThumbSrc ? src : thumbSrc;
  }
  const label = prompt || 'Generated image';

  const unreadable = src !== null && failedSrc === src;
  if (src === null || displaySrc === null || unreadable) {
    return (
      <div
        className="my-1.5 flex aspect-square w-chat-card max-w-full items-center justify-center overflow-hidden rounded-xl bg-elevated"
        title={label}
        {...(running
          ? { role: 'status', 'aria-label': `Generating ${label}` }
          : { 'aria-label': label })}
      >
        {running ? (
          <GeneratingGrid />
        ) : (
          <span className="px-6 text-center text-body text-pretty text-muted">
            {failureText(text, unreadable)}
          </span>
        )}
      </div>
    );
  }

  return (
    <>
      <div className="group relative my-1.5 aspect-square w-chat-card max-w-full">
        <button
          onClick={() => {
            setOpen(true);
          }}
          title={`View ${label}`}
          className="block h-full w-full overflow-hidden rounded-xl bg-elevated"
        >
          <img
            src={displaySrc}
            alt={label}
            draggable={false}
            loading="lazy"
            decoding="async"
            className="h-full w-full object-contain"
            onError={() => {
              if (displaySrc === src) setFailedSrc(src);
              else setFailedThumbSrc(displaySrc);
            }}
          />
        </button>
        <span className="absolute right-2 top-2 can-hover:opacity-0 transition-opacity duration-150 ease-out group-focus-within:opacity-100 group-hover:opacity-100">
          <CopyImageButton src={src} label={label} />
        </span>
      </div>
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

// Whatever the run can say for itself: a file that will not load names itself,
// then the producer's own reason, and only then a bare statement.
function failureText(text: string, unreadable: boolean): string {
  if (unreadable) return `This image could not be opened: ${text}`;
  return text || 'No image was generated.';
}

// Two layers: a dim grid across the whole square, and the same grid used as a
// mask over a diagonal band that drifts, so the dots themselves brighten in a
// slow sweep rather than a highlight sliding over the surface.
function GeneratingGrid() {
  return (
    <div className="relative h-full w-full" aria-hidden>
      <div className="image-grid-dots absolute inset-0" />
      <div className="image-grid-mask absolute inset-0 overflow-hidden">
        <div className="image-grid-sweep absolute -inset-1/2" />
      </div>
    </div>
  );
}
