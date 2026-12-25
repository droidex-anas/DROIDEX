import { useState } from 'react';
import { FolderOpen } from '@droidex/icons';
import { attachmentDisplayName, fileKindInfo } from '../../lib/fileKind';
import type { OpenedFiles } from '../../lib/openedFiles';
import { useOpenedImageName } from '../composer/useAttachmentDisplayName';
import { ImageLightbox } from '../media/ImageLightbox';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { AttachedFileBody, revealAttachedFile, useAttachedFile } from './AttachedFile';
import { ViewerHeader } from './ViewerHeader';

/** An opened file or pictures over the page, for where there is no side panel to show them in. */
export function FileViewer({ opened, onClose }: { opened: OpenedFiles; onClose: () => void }) {
  return opened.kind === 'file' ? (
    <FileDialog path={opened.path} name={opened.name} onClose={onClose} />
  ) : (
    <PictureDialog opened={opened} onClose={onClose} />
  );
}

function PictureDialog({
  opened: { images, index: openedAt },
  onClose,
}: {
  opened: Extract<OpenedFiles, { kind: 'images' }>;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(openedAt);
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
