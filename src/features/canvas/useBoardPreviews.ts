// The board's live previews across renders: which design each frame shows
// (previewLabels.ts) and which frames hold one of the four preview slots
// (previewSlots.ts). Both are retained, so a frame keeps its design while a
// newer revision builds and keeps its slot while it stays in view.

import { useIsPresent } from 'framer-motion';
import { useMemo, useState, type ReactNode } from 'react';
import type { BoardInteraction } from './canvasState';
import type { PreviewSelections } from './DesignPreview';
import { NO_SHOWN_REVISIONS, shownRevisions } from './previewLabels';
import { NO_PREVIEW_SLOTS, reducePreviewSlots } from './previewSlots';
import type { CanvasFrame } from '@droidex/protocol';

export function useBoardPreviews(
  frames: CanvasFrame[],
  visible: string[],
  interaction: BoardInteraction,
  renderPreview: (
    frame: CanvasFrame,
    revisionId: string,
    selections: PreviewSelections,
  ) => ReactNode,
  {
    selections,
    demanded,
  }: {
    selections: PreviewSelections;
    /** Frames an agent is waiting to capture (previewDemand.ts). */
    demanded: readonly string[];
  },
) {
  const [retainedSlots, setRetainedSlots] = useState(NO_PREVIEW_SLOTS);
  const [retainedShown, setRetainedShown] = useState(NO_SHOWN_REVISIONS);
  // Only a frame with something to show has a document to run.
  const shown = shownRevisions(retainedShown, frames);
  if (shown !== retainedShown) setRetainedShown(shown);
  // Closing the pane releases the previews as it starts to leave (spec §4).
  // Holding them, every frame its shrinking width uncovered would claim a slot
  // and start a guest that is gone a moment later.
  const isLeaving = !useIsPresent();
  const slots = isLeaving
    ? NO_PREVIEW_SLOTS
    : reducePreviewSlots(retainedSlots, {
        designIds: frames
          .filter((frame) => shown.has(frame.designId))
          .map((frame) => frame.designId),
        visible,
        interacted: interaction.interactedFrameId,
        selected: interaction.selectedFrameIds,
        demanded,
      });
  if (slots !== retainedSlots) setRetainedSlots(slots);

  // Kept across renders that change none of them, so a frame that holds a
  // slot is not drawn again for a board render that leaves its preview alone.
  const previews = useMemo(
    () =>
      new Map(
        frames.flatMap((frame) => {
          const revisionId = shown.get(frame.designId);
          return revisionId !== undefined && slots.live.includes(frame.designId)
            ? [[frame.designId, renderPreview(frame, revisionId, selections)] as const]
            : [];
        }),
      ),
    [frames, shown, slots.live, renderPreview, selections],
  );

  return useMemo(
    () => ({
      shown,
      released: slots.released,
      /** One frame's live preview, or null when it holds no slot. */
      preview: (frame: CanvasFrame): ReactNode | null => previews.get(frame.designId) ?? null,
    }),
    [shown, slots.released, previews],
  );
}
