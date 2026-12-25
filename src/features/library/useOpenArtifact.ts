import { useCallback } from 'react';
import type { ArtifactRecord } from '@droidex/protocol';
import { sidePanelSession } from '../../components/files/sidePanelSession';
import { useStoreApi, useStoreDispatch } from '../../hooks/useStore';
import { isLatestOpening, nextOpening, type FilesToOpen } from '../../lib/openedFiles';
import { toast } from '../../lib/toast';
import { artifactFilename } from './artifactFilename';
import { readLibraryArtifact } from './libraryClient';
import { openArtifact, type OpenedArtifact } from './openedArtifact';
import { useLibraryObjectUrl } from './useLibrary';

/**
 * Opens an artifact from a chat: a doc, a picture or a file in a tab beside it,
 * and one with a surface of its own (a table, a design, a change) at full size.
 */
export function useOpenArtifact(): (opened: OpenedArtifact) => void {
  const dispatch = useStoreDispatch();
  const { getState } = useStoreApi();
  const objectUrl = useLibraryObjectUrl();
  return useCallback(
    (opened) => {
      const { artifact } = opened;
      const opening = nextOpening();
      const appSessionId = sidePanelSession(getState());
      if (!appSessionId) {
        openArtifact(opened);
        return;
      }
      if (artifact.kind === 'doc') {
        dispatch({
          type: 'OPEN_UTILITY_TOOL',
          tool: 'document',
          appSessionId,
          tabId: `document:${artifact.id}`,
          artifactId: artifact.id,
          label: artifact.title,
        });
        return;
      }
      const url = artifact.kind === 'image' ? objectUrl(artifact.id) : null;
      if (url) {
        const image = { reference: artifact.title, src: url, label: artifact.title };
        dispatch({
          type: 'OPEN_UTILITY_TOOL',
          tool: 'file',
          appSessionId,
          opened: { kind: 'images', images: [image], index: 0, opening },
        });
        return;
      }
      if (artifact.kind !== 'file') {
        openArtifact(opened);
        return;
      }
      storedFile(artifact).then(
        (file) => {
          if (!isLatestOpening(opening)) return;
          if (file)
            dispatch({
              type: 'OPEN_UTILITY_TOOL',
              tool: 'file',
              appSessionId,
              opened: { ...file, opening },
            });
          else openArtifact(opened);
        },
        (cause: unknown) =>
          toast.error(cause instanceof Error ? cause.message : `Could not open ${artifact.title}.`),
      );
    },
    [dispatch, getState, objectUrl],
  );
}

async function storedFile(artifact: ArtifactRecord): Promise<FilesToOpen | null> {
  const { objectPath } = await readLibraryArtifact(artifact.id);
  return objectPath ? { kind: 'file', path: objectPath, name: artifactFilename(artifact) } : null;
}
