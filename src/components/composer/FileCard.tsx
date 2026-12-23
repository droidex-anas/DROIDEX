import { lazy, startTransition, Suspense, useState } from 'react';
import { createPortal } from 'react-dom';
import { Play } from '@droidex/icons';
import { attachmentDisplayName, fileKindInfo } from '../../lib/fileKind';
import { attachmentFilePath, fileThumbSrc, imageSrc, imageThumbSrc } from '../../lib/localImage';
import { FILE_KIND_ICON } from '../files/fileKindIcon';
import { AttachmentCard } from './AttachmentCard';
import { useAttachmentDisplayName } from './useAttachmentDisplayName';

// The viewer and its renderers (pdf.js, the document view) load on first open.
const FileViewer = lazy(() =>
  import('../files/FileViewer').then((m) => ({ default: m.FileViewer })),
);

/**
 * An attached file as a card: a document shows its first page, a video its
 * poster, a picture itself, any other file its kind's icon. Clicking it opens the file in the
 * viewer; in the composer the corner badge removes it.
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
  const [viewing, setViewing] = useState(false);
  return (
    <>
      <AttachmentCard
        name={displayName}
        iconName={fileName}
        title={filePath ? `View ${displayName}` : displayName}
        onOpen={
          filePath
            ? () => {
                startTransition(() => {
                  setViewing(true);
                });
              }
            : undefined
        }
        onRemove={onRemove}
        preview={<FilePreview fileName={fileName} src={previewSrc(path, workspaceRoot)} />}
      />
      <Suspense fallback={null}>
        {viewing &&
          filePath &&
          // Portalled: a sent message's row is transformed, which would pin a
          // fixed overlay inside the bubble.
          createPortal(
            <FileViewer
              path={filePath}
              name={displayName}
              fileName={attachmentDisplayName(filePath)}
              onClose={() => {
                setViewing(false);
              }}
            />,
            document.body,
          )}
      </Suspense>
    </>
  );
}

function previewSrc(path: string, workspaceRoot?: string | null): string | null {
  if (fileKindInfo(attachmentDisplayName(path)).kind !== 'image')
    return fileThumbSrc(path, workspaceRoot);
  return imageThumbSrc(path, 512, workspaceRoot) ?? imageSrc(path, workspaceRoot);
}

// The kind's icon holds the place until its picture is drawn, and stays when
// this platform or this file has none.
function FilePreview({ fileName, src }: { fileName: string; src: string | null }) {
  const { kind } = fileKindInfo(fileName);
  const Icon = FILE_KIND_ICON[kind];
  // Keyed by src, so a card handed another file waits for that one's picture.
  const [drawnSrc, setDrawnSrc] = useState<string | null>(null);
  const drawn = src !== null && drawnSrc === src;
  const fillsCard = kind === 'video' || kind === 'image';
  return (
    <>
      {!drawn && <Icon className="size-7 text-muted" />}
      {src !== null && (
        <span
          className={
            fillsCard
              ? 'absolute inset-0'
              : // The page peeks up from the footer, cut off below its top.
                `absolute inset-x-4 bottom-0 top-3 overflow-hidden rounded-t-md ${drawn ? 'shadow-sm' : ''}`
          }
        >
          <img
            src={src}
            alt=""
            draggable={false}
            className={`h-full w-full object-cover ${fillsCard ? '' : 'object-top'} ${drawn ? '' : 'invisible'}`}
            onLoad={() => {
              setDrawnSrc(src);
            }}
          />
        </span>
      )}
      {drawn && kind === 'video' && (
        <span className="relative flex size-control-sm items-center justify-center rounded-full bg-bg/70 text-primary">
          <Play className="size-icon-sm fill-current" />
        </span>
      )}
    </>
  );
}
