import { useCallback } from 'react';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { isEmbedded } from '../../lib/embed';
import { openArtifact, type OpenedArtifact } from './openedArtifact';

/** Opens an artifact from a chat: a doc in a tab beside it, anything else at full size over it. */
export function useOpenArtifact(): (opened: OpenedArtifact) => void {
  const dispatch = useStoreDispatch();
  const appSessionId = useStoreSelector((state) =>
    state.mainView === 'session' && !isEmbedded() ? state.activeAppSessionId : null,
  );
  return useCallback(
    (opened) => {
      const { artifact } = opened;
      if (artifact.kind !== 'doc' || !appSessionId) {
        openArtifact(opened);
        return;
      }
      dispatch({
        type: 'OPEN_UTILITY_TOOL',
        tool: 'document',
        appSessionId,
        tabId: `document:${artifact.id}`,
        artifactId: artifact.id,
        label: artifact.title,
      });
    },
    [appSessionId, dispatch],
  );
}
