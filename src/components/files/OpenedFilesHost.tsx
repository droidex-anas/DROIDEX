import { lazy, startTransition, Suspense, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useViewportLayout } from '../../hooks/useViewportLayout';
import { useStoreApi, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { onOpenFiles, type OpenedFiles } from '../../lib/openedFiles';
import { named } from '../../lib/lazyNamed';
import { sidePanelSession } from './sidePanelSession';

// The viewer and its renderers (pdf.js, the document view) load on first open.
const FileViewer = lazy(named(() => import('./FileViewer'), 'FileViewer'));

/**
 * Shows what `openFiles` was given: pictures over the page, from where they can
 * go on beside the chat, and a file beside the chat at once. A file opens over
 * the page too where no chat of the app's is in sight, such as over the Bot's or
 * before a first prompt is sent. Mounted once, at the app's root.
 */
export function OpenedFilesHost({
  onOverPage,
}: {
  /** Hears when something opens over the page, and when it closes. */
  onOverPage?: (isOpen: boolean) => void;
}) {
  const { getState } = useStoreApi();
  const dispatch = useStoreDispatch();
  const besideSessionId = useStoreSelector(sidePanelSession);
  const { phone } = useViewportLayout();
  const [overPage, setOverPage] = useState<OpenedFiles | null>(null);
  useEffect(
    () =>
      onOpenFiles((opened) => {
        const appSessionId = sidePanelSession(getState());
        if (opened.kind === 'file' && appSessionId) {
          dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'file', appSessionId, opened });
          return;
        }
        startTransition(() => {
          setOverPage(opened);
        });
      }),
    [dispatch, getState],
  );
  const isOverPage = overPage !== null;
  useEffect(() => {
    onOverPage?.(isOverPage);
  }, [isOverPage, onOverPage]);
  return (
    overPage &&
    // Portalled: it can be opened from inside another dialog, and goes over it.
    createPortal(
      <Suspense fallback={null}>
        <FileViewer
          key={overPage.opening}
          opened={overPage}
          onClose={() => {
            setOverPage(null);
          }}
          onOpenBeside={
            // A phone has no room beside the chat.
            besideSessionId === null || phone
              ? undefined
              : (opened) => {
                  setOverPage(null);
                  dispatch({
                    type: 'OPEN_UTILITY_TOOL',
                    tool: 'file',
                    appSessionId: besideSessionId,
                    opened,
                  });
                }
          }
        />
      </Suspense>,
      document.body,
    )
  );
}
