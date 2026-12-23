import type { ComposerDraftImage } from '../../features/composer-drafts/composerDrafts';
import { pictureName } from '../../lib/fileKind';
import type { CropRect } from '../../lib/images';
import { imageSrc } from '../../lib/localImage';
import { ImageLightbox } from '../media/ImageLightbox';

/**
 * The full view of the draft's images, opened from any of their tiles and
 * stepping through them all. Pasted images are the draft's own copies, so they
 * can be cropped; an image attached by its path is the user's file and only shown.
 */
export function ComposerImageViewer({
  images,
  attachedPaths,
  workspaceRoot,
  openKey,
  onOpen,
  onCrop,
}: {
  images: readonly ComposerDraftImage[];
  attachedPaths: readonly string[];
  workspaceRoot: string | null | undefined;
  /** A pasted image's id, which outlives a crop, or an attached image's path. */
  openKey: string | null;
  onOpen: (key: string | null) => void;
  onCrop: (id: string, rect: CropRect) => Promise<void>;
}) {
  const pictures = [
    ...images.map(({ id, path }) => ({ key: id, path, pasted: true })),
    ...attachedPaths.map((path) => ({ key: path, path, pasted: false })),
  ].flatMap((picture) => {
    const src = imageSrc(picture.path, workspaceRoot);
    return src === null ? [] : [{ ...picture, src }];
  });
  const index = pictures.findIndex((picture) => picture.key === openKey);
  if (index < 0) return null;
  const { key, path, src, pasted } = pictures[index];
  return (
    <ImageLightbox
      src={src}
      label={pictureName(path) ?? 'Image'}
      onClose={() => {
        onOpen(null);
      }}
      onCrop={pasted ? (rect) => onCrop(key, rect) : undefined}
      pages={
        pictures.length > 1
          ? {
              srcs: pictures.map((picture) => picture.src),
              index,
              onShow: (at) => {
                onOpen(pictures[at].key);
              },
            }
          : undefined
      }
    />
  );
}
