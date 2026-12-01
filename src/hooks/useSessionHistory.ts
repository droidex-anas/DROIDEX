import { useLayoutEffect } from 'react';
import { shallowEqual, useStoreDispatch, useStoreSelector } from './useStore';
import { loadSessionHistory } from '../lib/commands';
import { transcriptRehydrationLimit } from '../lib/transcriptStoreMemory';

// Initial history responses have no request id, so the in-flight send is the
// only safe dedupe boundary. This set bridges one commit's layout effects; the
// microtask then yields dedupe to the store's loading status.
const pendingInitialHistory = new Set<string>();

// Loads a shown session's stored transcript once, and again after memory
// pressure released it. Null shows nothing and loads nothing. A layout effect
// starts the fetch before paint instead of giving a cold session one skeleton
// frame first.
export function useSessionHistory(appSessionId: string | null): void {
  const dispatch = useStoreDispatch();
  const { loaded, restore } = useStoreSelector(
    (state) => ({
      loaded: appSessionId ? state.historyLoaded[appSessionId] : false,
      restore: appSessionId ? state.sessionRestore[appSessionId] : undefined,
    }),
    shallowEqual,
  );

  useLayoutEffect(() => {
    if (!appSessionId) return;
    if (loaded || restore?.status === 'failed') {
      pendingInitialHistory.delete(appSessionId);
      return;
    }
    if (restore?.status === 'loading') {
      pendingInitialHistory.delete(appSessionId);
      return;
    }
    if (pendingInitialHistory.has(appSessionId)) return;
    pendingInitialHistory.add(appSessionId);
    queueMicrotask(() => pendingInitialHistory.delete(appSessionId));
    dispatch({ type: 'SESSION_RESTORE_START', appSessionId });
    loadSessionHistory(appSessionId, undefined, transcriptRehydrationLimit(restore));
  }, [appSessionId, loaded, restore, dispatch]);
}
