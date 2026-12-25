import { imageSrc, imageThumbSrc } from '../../lib/localImage';
import { ImageChip } from '../composer/ImageChip';
import { usePictureName } from '../composer/useAttachmentDisplayName';
import { useProseWorkspaceRoot } from '../transcript/ProseFileLink';
import { CopyImageButton } from './CopyImageButton';
import { useFileOpener } from '../files/useFileOpener';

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
  const name = usePictureName(path);
  const label = name ?? 'Image';
  const open = useFileOpener();
  return (
    <ImageChip
      src={displaySrc}
      name={name}
      onOpen={() => {
        if (src) open({ kind: 'images', images: [{ reference: path, src }], index: 0 });
      }}
      onRemove={onRemove}
      corner={
        src &&
        !onRemove && (
          <span className="absolute right-1.5 top-1.5 opacity-0 transition-opacity duration-150 ease-out group-focus-within/chip:opacity-100 group-hover/chip:opacity-100">
            <CopyImageButton src={src} label={label} />
          </span>
        )
      }
    />
  );
}
