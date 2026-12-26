import { useState } from 'react';
import { FolderOpen } from '@droidex/icons';
import { attachmentDisplayName, fileKindInfo } from '../../lib/fileKind';
import type { OpenedFiles } from '../../lib/openedFiles';
import { useOpenedImageName } from '../composer/useAttachmentDisplayName';
import { ImageLightbox } from '../media/ImageLightbox';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { AttachedFileBody, revealAttachedFile, useAttachedFile } from './AttachedFile';
import { liftPicture } from './pictureFlight';
import { ViewerHeader } from './ViewerHeader';

type OpenedImages = Extract<OpenedFiles, { kind: 'images' }>;

/** Pictures at full size over the page, or a file where there is no side panel to show it in. */
export function FileViewer({
  opened,
  onClose,
  onOpenBeside,
}: {
  opened: OpenedFiles;
  onClose: () => void;
  /** Set where a side panel can take the pictures, at the one on screen. */
  onOpenBeside?: (opened: OpenedImages) => void;
}) {
  return opened.kind === 'file' ? (
    <FileDialog path={opened.path} name={opened.name} onClose={onClose} />
  ) : (
    <PictureDialog opened={opened} onClose={onClose} onOpenBeside={onOpenBeside} />
  );
}

function PictureDialog({
  opened,
  onClose,
  onOpenBeside,
}: {
  opened: OpenedImages;
  onClose: () => void;
  onOpenBeside?: (opened: OpenedImages) => void;
}) {
  const { images, opening } = opened;
  const [index, setIndex] = useState(opened.index);
  const label = useOpenedImageName(images[index]);
  return (
    <ImageLightbox
      src={images[index].src}
      label={label}
      pages={
        images.length > 1
          ? { srcs: images.map((image) => image.src), index, onShow: setIndex }
          : undefined
      }
      onClose={onClose}
      onOpenBeside={
        onOpenBeside &&
        ((picture) => {
          liftPicture(picture, opening);
          onOpenBeside({ ...opened, index });
        })
      }
    />
  );
}

function FileDialog({ path, name, onClose }: { path: string; name: string; onClose: () => void }) {
  const { loaded, meta } = useAttachedFile(path);
  // A recording is one player, so its dialog is only as tall as that.
  const compact = fileKindInfo(attachmentDisplayName(path)).kind === 'audio';
  return (
    <Dialog onClose={onClose} size={compact ? 'content' : 'expanded'}>
      <ViewerHeader title={name} meta={meta} onClose={onClose}>
        <Button
          variant="ghost"
          size="sm"
          icon={FolderOpen}
          onClick={() => {
            revealAttachedFile(path);
          }}
        >
          Show in folder
        </Button>
      </ViewerHeader>
      <div
        className={`mt-4 overflow-hidden rounded-lg bg-bg ${compact ? 'h-48' : 'min-h-0 flex-1'}`}
      >
        <AttachedFileBody loaded={loaded} path={path} name={name} />
      </div>
    </Dialog>
  );
}
