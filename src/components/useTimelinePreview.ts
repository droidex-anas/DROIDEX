import { useCallback, useEffect, useRef, useState } from 'react';

import type { ConversationAnchor } from './chatFeedTurns';
import { pushEscapeLayer } from './ui/escapeStack';

// Moving from a tick onto its preview card crosses a small gap.
const PREVIEW_HIDE_DELAY_MS = 100;

export function useTimelinePreview(anchors: readonly ConversationAnchor[]) {
  const [previewTarget, setPreviewTarget] = useState<{
    id: string;
    tick: HTMLElement;
  } | null>(null);
  const hideTimerRef = useRef<number | undefined>(undefined);
  // Hover truth for the preview card, kept outside state because the close
  // timer reads it after the crossing events have all settled.
  const previewCardHoveredRef = useRef(false);

  useEffect(
    () => () => {
      window.clearTimeout(hideTimerRef.current);
    },
    [],
  );

  // A dismissed or unmounted card cannot be relied on to deliver a leave event.
  const closePreview = useCallback(() => {
    previewCardHoveredRef.current = false;
    setPreviewTarget(null);
  }, []);

  const showPreview = useCallback((tick: HTMLElement, id: string) => {
    window.clearTimeout(hideTimerRef.current);
    setPreviewTarget((current) =>
      current?.id === id && current.tick === tick ? current : { id, tick },
    );
  }, []);

  const hidePreviewSoon = useCallback(() => {
    window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      // Crossing onto the card interleaves leave and enter across the pointer
      // and mouse streams, so the timer can outlive the entering handler; only
      // close when the pointer truly left both surfaces.
      if (previewCardHoveredRef.current) return;
      closePreview();
    }, PREVIEW_HIDE_DELAY_MS);
  }, [closePreview]);

  const keepPreview = useCallback(() => {
    previewCardHoveredRef.current = true;
    window.clearTimeout(hideTimerRef.current);
  }, []);

  const leavePreview = useCallback(() => {
    previewCardHoveredRef.current = false;
    hidePreviewSoon();
  }, [hidePreviewSoon]);

  const previewIndex = previewTarget
    ? anchors.findIndex((anchor) => anchor.id === previewTarget.id)
    : -1;
  const preview = previewIndex >= 0 ? anchors[previewIndex] : undefined;
  const isPreviewOpen = preview !== undefined;

  useEffect(() => {
    if (previewTarget !== null && preview === undefined) closePreview();
  }, [closePreview, preview, previewTarget]);

  useEffect(() => {
    if (!isPreviewOpen) return undefined;
    return pushEscapeLayer(closePreview);
  }, [closePreview, isPreviewOpen]);

  return {
    closePreview,
    hidePreviewSoon,
    isPreviewOpen,
    keepPreview,
    leavePreview,
    preview,
    previewIndex,
    previewTarget,
    showPreview,
  };
}
