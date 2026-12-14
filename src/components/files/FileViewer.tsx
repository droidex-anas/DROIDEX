import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { FolderOpen } from '@droidex/icons';
import { readAttachmentPreview, revealAttachment } from '../../lib/desktop';
import type { FilePreviewPayload } from '../../lib/desktopContract';
import { wrapTabFocus } from '../../lib/focusTrap';
import { pushEscapeLayer } from '../ui/escapeStack';
import {
  ViewerCloseButton,
  ViewerToolbar,
  ViewerToolbarButton,
  ViewerToolbarDivider,
} from '../media/viewerChrome';
import { previewErrorMessage } from '../../lib/filePreview';
import { FilePreviewBody } from './FilePreviewPane';
import { PreviewLoading, PreviewProblem } from './PreviewStatus';

type Loaded = { payload: FilePreviewPayload } | { error: string };

/**
 * The image viewer's full-window view for any other attachment: a PDF's pages,
 * Markdown as a document, text, CSV, Word and Excel, through the Files pane's
 * renderers. `fileName` picks the renderer; `name` is what the user sees.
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
  const dialogRef = useRef<HTMLDivElement>(null);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const reveal = () => void revealAttachment(path);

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

  // The same modal manners as the image viewer: focus moves in and back out,
  // Escape closes only this layer, Tab stays inside, the page does not scroll.
  const close = useEffectEvent(onClose);
  useEffect(() => {
    const opener = document.activeElement;
    dialogRef.current?.focus();
    const popEscape = pushEscapeLayer(() => {
      close();
    });
    const onKeyDown = (event: KeyboardEvent) => {
      wrapTabFocus(event, dialogRef.current);
    };
    window.addEventListener('keydown', onKeyDown, true);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      popEscape();
      window.removeEventListener('keydown', onKeyDown, true);
      document.body.style.overflow = previousOverflow;
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={`File: ${name}`}
      tabIndex={-1}
      className="fixed inset-0 z-dialog animate-fade-in bg-bg/60 focus:outline-none"
      onClick={onClose}
    >
      <div className="absolute inset-0 flex justify-center px-8 pb-24 pt-16">
        <div
          className="flex h-full w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-surface shadow-lg"
          onClick={(event) => {
            event.stopPropagation();
          }}
        >
          {loaded === null && <PreviewLoading label={`Loading ${name}`} />}
          {loaded && 'error' in loaded && (
            <PreviewProblem title="Couldn't open this file" detail={loaded.error} />
          )}
          {loaded && 'payload' in loaded && (
            <FilePreviewBody payload={loaded.payload} fileName={fileName} onReveal={reveal} />
          )}
        </div>
      </div>
      <ViewerCloseButton onClose={onClose} />
      <ViewerToolbar label="File controls">
        <span className="max-w-80 truncate px-2 text-label text-secondary">{name}</span>
        <ViewerToolbarDivider />
        <ViewerToolbarButton label="Show in folder" onClick={reveal}>
          <FolderOpen className="size-icon-md" />
        </ViewerToolbarButton>
      </ViewerToolbar>
    </div>
  );
}
