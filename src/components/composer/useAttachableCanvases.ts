import { useEffect, useMemo, useState } from 'react';
import type { ArtifactRecord } from '@droidex/protocol';
import { searchCanvases } from '../../features/canvas/canvasChats';
import { useCanvases } from '../../features/canvas/useCanvases';
import { searchLibraryArtifacts } from '../../features/library/libraryClient';

export interface AttachableCanvas {
  canvasId: string;
  name: string;
  updatedAt: number;
  designs: readonly ArtifactRecord[];
}

// As many as one Library search returns.
const MAX_DESIGNS = 2000;
const NO_CANVASES: readonly AttachableCanvas[] = [];

/** Every canvas with the designs on it, the last edited first. The Library already holds each design. */
export function useAttachableCanvases(enabled: boolean) {
  const { canvases, retry: retryCanvases } = useCanvases(enabled);
  const [designs, setDesigns] = useState<readonly ArtifactRecord[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // Read again when a canvas changes, as its designs may have too.
  useEffect(() => {
    if (canvases.status !== 'listed') return;
    let active = true;
    searchLibraryArtifacts({ kind: 'design', sortBy: 'recent', limit: MAX_DESIGNS }).then(
      (found) => {
        if (!active) return;
        setDesigns(found);
        setFailure(null);
      },
      (cause: unknown) => {
        if (active) setFailure(cause instanceof Error ? cause.message : 'Try again in a moment.');
      },
    );
    return () => {
      active = false;
    };
  }, [attempt, canvases]);

  const attachable = useMemo(() => {
    if (canvases.status !== 'listed' || designs === null) return null;
    const byCanvas = Map.groupBy(designs, ({ designLink }) => designLink?.canvasId);
    return searchCanvases(canvases.summaries, '').flatMap(
      ({ canvasId, name, updatedAt }): AttachableCanvas[] => {
        const onCanvas = byCanvas.get(canvasId);
        return onCanvas ? [{ canvasId, name, updatedAt, designs: onCanvas }] : [];
      },
    );
  }, [canvases, designs]);

  return {
    canvases: attachable ?? NO_CANVASES,
    waiting: attachable === null,
    failed: canvases.status === 'failed' ? canvases.message : failure,
    retry: () => {
      if (canvases.status === 'failed') retryCanvases();
      setFailure(null);
      setAttempt((current) => current + 1);
    },
  };
}
