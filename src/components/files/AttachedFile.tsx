import { useEffect, useState } from 'react';
import { readAttachmentPreview, revealAttachment } from '../../lib/desktop';
import type { FilePreviewPayload } from '../../lib/desktopContract';
import { attachmentDisplayName, fileSummary } from '../../lib/fileKind';
import { previewErrorMessage } from '../../lib/filePreview';
import { toast } from '../../lib/toast';
import { FilePreviewBody } from './FilePreviewPane';
import { PreviewLoading, PreviewProblem } from './PreviewStatus';

type Loaded = { payload: FilePreviewPayload } | { error: string };

export function revealAttachedFile(path: string): void {
  revealAttachment(path).catch((error: unknown) => toast.error(previewErrorMessage(error)));
}

/** A file outside the workspace, read whole, and what to say about it. Key its owner by the opening. */
export function useAttachedFile(path: string): { loaded: Loaded | null; meta: string } {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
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
  const size = loaded && 'payload' in loaded ? loaded.payload.totalSize : 0;
  return { loaded, meta: fileSummary(attachmentDisplayName(path), size) };
}

export function AttachedFileBody({
  loaded,
  path,
  name,
}: {
  loaded: Loaded | null;
  path: string;
  name: string;
}) {
  if (loaded === null) return <PreviewLoading label={`Loading ${name}`} />;
  if ('error' in loaded)
    return <PreviewProblem title="Couldn't open this file" detail={loaded.error} />;
  return <FilePreviewBody payload={loaded.payload} fileName={attachmentDisplayName(path)} />;
}
