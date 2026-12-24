import { useState } from 'react';
import { ImageOff } from '@droidex/icons';
import { imageSrc, imageThumbSrc, pathBaseName } from '../../lib/localImage';
import { useProseWorkspaceRoot } from '../transcript/ProseFileLink';
import { CopyImageButton } from './CopyImageButton';
import { ImageLightbox } from './ImageLightbox';

/**
 * An image inside a message body. Rendered as a bounded preview so a retina
 * screenshot cannot blow out the transcript, and clickable to inspect full size.
 * A reference we cannot load (relative path, deleted attachment, unsupported
 * type) degrades to a compact row naming it instead of a broken-image glyph.
 */
export function TranscriptImage({
  reference,
  alt,
  title,
  small = false,
}: {
  reference: string;
  alt?: string;
  title?: string;
  // A picture among words, kept to a thumbnail so the sentence stays readable.
  small?: boolean;
}) {
  const workspaceRoot = useProseWorkspaceRoot();
  const src = imageSrc(reference, workspaceRoot);
  const displaySrc = src === null ? null : (imageThumbSrc(reference, 512, workspaceRoot) ?? src);
  // Keyed by src rather than a plain flag: markdown reuses this node position for
  // whatever image the next render puts there, and a stale failure would hide a
  // perfectly loadable replacement.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = failedSrc !== null && failedSrc === displaySrc;
  const [open, setOpen] = useState(false);
  // Markdown images frequently carry an empty alt, so fall back to the file name.
  const altLabel = alt?.trim() ?? '';
  const baseName = pathBaseName(reference);
  let label = reference;
  if (baseName.length > 0) label = baseName;
  if (altLabel.length > 0) label = altLabel;

  if (src === null || displaySrc === null || failed) {
    return (
      <span
        title={title ?? reference}
        className="my-1 inline-flex max-w-full items-center gap-1.5 rounded-md bg-elevated/50 px-2 py-1 text-label text-muted"
      >
        <ImageOff className="size-icon-sm shrink-0" />
        <span className="truncate">{label}</span>
      </span>
    );
  }

  return (
    <>
      <span
        className={`group relative inline-block max-w-full ${small ? 'my-1 align-middle' : 'my-1.5'}`}
      >
        <button
          onClick={() => {
            setOpen(true);
          }}
          title={title ?? `View ${label}`}
          className="block max-w-full overflow-hidden rounded-lg bg-bg/40 transition-colors duration-150 ease-out hover:bg-elevated/40"
        >
          <img
            src={displaySrc}
            alt={label}
            draggable={false}
            loading="lazy"
            decoding="async"
            className={`block max-w-full object-contain ${small ? 'max-h-16' : 'max-h-64'}`}
            onError={() => {
              setFailedSrc(displaySrc);
            }}
          />
        </button>
        {!small && (
          <span className="absolute right-2 top-2 opacity-0 transition-opacity duration-150 ease-out group-focus-within:opacity-100 group-hover:opacity-100">
            <CopyImageButton src={src} label={label} />
          </span>
        )}
      </span>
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
