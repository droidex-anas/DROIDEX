import { useState } from 'react';
import { imageSrc, imageThumbSrc } from '../../lib/localImage';
import { ImageChip } from '../composer/ImageChip';
import { useAttachmentDisplayName } from '../composer/useAttachmentDisplayName';
import { useProseWorkspaceRoot } from '../transcript/ProseFileLink';
import { CopyImageButton } from './CopyImageButton';
import { ImageLightbox } from './ImageLightbox';

/**
 * An image attached to a message: the composer's picture tile, so a pasted
 * image looks the same before and after sending. Clicking it opens the full
 * view, and hovering shows a copy action, or while it can still be taken off,
 * its remove badge. A file that is gone stays as a named placeholder rather
 * than vanishing.
 */
export function ImageAttachmentChip({ path, onRemove }: { path: string; onRemove?: () => void }) {
  const workspaceRoot = useProseWorkspaceRoot();
  const src = imageSrc(path, workspaceRoot);
  const displaySrc = src === null ? null : (imageThumbSrc(path, 512, workspaceRoot) ?? src);
  const label = useAttachmentDisplayName(path);
  const [open, setOpen] = useState(false);
  return (
    <>
      <ImageChip
        src={displaySrc}
        label={label}
        onOpen={() => {
          setOpen(true);
        }}
        onRemove={onRemove}
        corner={
          src &&
          !onRemove && (
            <span className="absolute right-1.5 top-1.5 opacity-0 transition-opacity duration-150 ease-out group-focus-within:opacity-100 group-hover:opacity-100">
              <CopyImageButton src={src} label={label} />
            </span>
          )
        }
      />
      {open && src && (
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
