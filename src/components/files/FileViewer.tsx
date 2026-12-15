import { useEffect, useState } from 'react';
import { FolderOpen, X } from '@droidex/icons';
import { readAttachmentPreview, revealAttachment } from '../../lib/desktop';
import type { FilePreviewPayload } from '../../lib/desktopContract';
import { previewErrorMessage } from '../../lib/filePreview';
import { toast } from '../../lib/toast';
import { Button } from '../ui/Button';
import { Dialog, DialogTitle } from '../ui/Dialog';
import { FilePreviewBody } from './FilePreviewPane';
import { PreviewLoading, PreviewProblem } from './PreviewStatus';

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

  return (
    <Dialog onClose={onClose} size="expanded">
      <div className="flex items-center gap-2">
        <DialogTitle className="min-w-0 flex-1 truncate">{name}</DialogTitle>
        <Button variant="ghost" size="sm" icon={FolderOpen} onClick={reveal}>
          Show in folder
        </Button>
        <Button variant="ghost" size="sm" icon={X} aria-label="Close" onClick={onClose} />
      </div>
      <div className="mt-4 min-h-0 flex-1 overflow-hidden rounded-lg bg-bg">
        {loaded === null && <PreviewLoading label={`Loading ${name}`} />}
        {loaded && 'error' in loaded && (
          <PreviewProblem title="Couldn't open this file" detail={loaded.error} />
        )}
        {loaded && 'payload' in loaded && (
          <FilePreviewBody payload={loaded.payload} fileName={fileName} onReveal={reveal} />
        )}
      </div>
    </Dialog>
  );
}
