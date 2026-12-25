import { lazy, Suspense } from 'react';
import { attachmentDisplayName } from '../../lib/fileKind';
import { attachmentFilePath } from '../../lib/localImage';
import { FileMark } from '../files/FileMark';
import { useFileOpener } from '../files/useFileOpener';
import { AttachmentCard } from './AttachmentCard';
import { useAttachmentDisplayName } from './useAttachmentDisplayName';

const AttachmentThumb = lazy(() =>
  import('./AttachmentThumb').then((m) => ({ default: m.AttachmentThumb })),
);

/**
 * An attached file as a card: a document shows its first page, a sheet its first
 * rows, a video its poster, any other file its mark. Clicking it opens it beside
 * the chat; in the composer the corner badge removes it.
 */
export function FileCard({
  path,
  name,
  workspaceRoot,
  onRemove,
}: {
  path: string;
  name?: string;
  workspaceRoot?: string | null;
  onRemove?: () => void;
}) {
  const displayName = useAttachmentDisplayName(path, name);
  const fileName = attachmentDisplayName(path);
  const filePath = attachmentFilePath(path, workspaceRoot);
  const open = useFileOpener();
  return (
    <AttachmentCard
      name={displayName}
      iconName={fileName}
      title={filePath ? `View ${displayName}` : displayName}
      onOpen={
        filePath
          ? () => {
              open({ kind: 'file', path: filePath, name: displayName });
            }
          : undefined
      }
      onRemove={onRemove}
      preview={
        <Suspense fallback={<FileMark name={fileName} large />}>
          <AttachmentThumb path={path} fileName={fileName} workspaceRoot={workspaceRoot} />
        </Suspense>
      }
    />
  );
}
