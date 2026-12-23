import { useEffect, useState } from 'react';
import { FolderOpen } from '@droidex/icons';
import { readAttachmentPreview, revealAttachment } from '../../lib/desktop';
import type { FilePreviewPayload } from '../../lib/desktopContract';
import { fileKindInfo } from '../../lib/fileKind';
import { previewErrorMessage } from '../../lib/filePreview';
import { formatFileSize } from '../../lib/fileSize';
import { toast } from '../../lib/toast';
import { Button } from '../ui/Button';
import { Dialog } from '../ui/Dialog';
import { FilePreviewBody } from './FilePreviewPane';
import { PreviewLoading, PreviewProblem } from './PreviewStatus';
import { ViewerHeader } from './ViewerHeader';

type Loaded = { payload: FilePreviewPayload } | { error: string };

/**
 * An attached file in a dialog: a PDF's pages, Markdown as a document, text,
 * CSV, Word and Excel, through the Files pane's renderers. `fileName` picks the
 * renderer; `name` is what the user sees.
 */
export function FileViewer({
  path,
  name,
  fileName,
  onClose,
}: {
  path: string;
  name: string;
  fileName: string;
  onClose: () => void;
}) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const reveal = () => {
    revealAttachment(path).catch((error: unknown) => toast.error(previewErrorMessage(error)));
  };

  useEffect(() => {
    let active = true;
    readAttachmentPreview(path).then(
      (payload) => {
        if (active) setLoaded({ payload });
      },
      (error: unknown) => {
        if (active) setLoaded({ error: previewErrorMessage(error) });
      },
    );
    return () => {
      active = false;
    };
  }, [path]);

  const { kind, label } = fileKindInfo(fileName);
  // A recording is one player, so its dialog is only as tall as that.
  const compact = kind === 'audio';
  const size = loaded && 'payload' in loaded ? loaded.payload.totalSize : 0;
  const meta = size > 0 ? `${label} · ${formatFileSize(size)}` : label;

  return (
    <Dialog onClose={onClose} size={compact ? 'content' : 'expanded'}>
      <ViewerHeader title={name} meta={meta} onClose={onClose}>
        <Button variant="ghost" size="sm" icon={FolderOpen} onClick={reveal}>
          Show in folder
        </Button>
      </ViewerHeader>
      <div
        className={`mt-4 overflow-hidden rounded-lg bg-bg ${compact ? 'h-48' : 'min-h-0 flex-1'}`}
      >
        {loaded === null && <PreviewLoading label={`Loading ${name}`} />}
        {loaded && 'error' in loaded && (
          <PreviewProblem title="Couldn't open this file" detail={loaded.error} />
        )}
        {loaded && 'payload' in loaded && (
          <FilePreviewBody payload={loaded.payload} fileName={fileName} />
        )}
      </div>
    </Dialog>
  );
}
