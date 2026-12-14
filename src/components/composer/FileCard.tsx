import { lazy, Suspense, useState } from 'react';
import { createPortal } from 'react-dom';
import { File } from '@droidex/icons';
import { attachmentDisplayName } from '../../lib/fileKind';
import { attachmentFilePath, pdfThumbSrc } from '../../lib/localImage';
import { AttachmentCard } from './AttachmentCard';
import { useAttachmentDisplayName } from './useAttachmentDisplayName';

// The viewer and its renderers (pdf.js, the document view) load on first open.
const FileViewer = lazy(() =>
  import('../files/FileViewer').then((m) => ({ default: m.FileViewer })),
);

/**
 * An attached file as a card: a PDF shows its first page, any other file its
 * icon. Clicking it opens the file in the viewer; in the composer the corner
 * badge removes it.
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
  const filePath = attachmentFilePath(path, workspaceRoot);
  const thumb = pdfThumbSrc(path, workspaceRoot);
  // Keyed by src so a card handed another file gets a fresh try.
  const [failedThumb, setFailedThumb] = useState<string | null>(null);
  const preview = thumb !== null && thumb !== failedThumb ? thumb : null;
  const [viewing, setViewing] = useState(false);
  return (
    <>
      <AttachmentCard
        name={displayName}
        iconName={attachmentDisplayName(path)}
        title={filePath ? `View ${displayName}` : displayName}
        onOpen={
          filePath
            ? () => {
                setViewing(true);
              }
            : undefined
        }
        onRemove={onRemove}
        preview={
          preview ? (
            // The page peeks up from the footer, cut off below its top.
            <span className="absolute inset-x-3 bottom-0 top-2.5 overflow-hidden rounded-t-sm shadow-sm">
              <img
                src={preview}
                alt=""
                draggable={false}
                className="h-full w-full object-cover object-top"
                onError={() => {
                  setFailedThumb(preview);
                }}
              />
            </span>
          ) : (
            <File className="size-icon-lg text-muted" />
          )
        }
      />
      {viewing &&
        filePath &&
        // Portalled: a sent message's row is transformed, which would pin a
        // fixed overlay inside the bubble.
        createPortal(
          <Suspense fallback={null}>
            <FileViewer
              path={filePath}
              name={displayName}
              fileName={attachmentDisplayName(filePath)}
              onClose={() => {
                setViewing(false);
              }}
            />
          </Suspense>,
          document.body,
        )}
    </>
  );
}
