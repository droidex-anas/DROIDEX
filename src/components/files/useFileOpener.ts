import { startTransition, useCallback } from 'react';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { isEmbedded } from '../../lib/embed';
import { nextOpening, showOverPage, type FilesToOpen } from '../../lib/openedFiles';

/** The chat whose side panel can show something opened now, or null where there is none. */
export function useSidePanelSession(): string | null {
  return useStoreSelector((state) =>
    state.mainView === 'session' && !isEmbedded() ? state.activeAppSessionId : null,
  );
}

/**
 * Opens a file or pictures in the File tab beside the chat, or over the page
 * where there is no chat, such as a prompt not sent yet.
 */
export function useFileOpener(): (files: FilesToOpen) => void {
  const dispatch = useStoreDispatch();
  const appSessionId = useSidePanelSession();
  return useCallback(
    (files) => {
      const opened = { ...files, opening: nextOpening() };
      if (appSessionId) {
        dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'file', appSessionId, opened });
        return;
      }
      startTransition(() => {
        showOverPage(opened);
      });
    },
    [appSessionId, dispatch],
  );
}
