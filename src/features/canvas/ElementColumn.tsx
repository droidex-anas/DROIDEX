// Edit's element panel, floating over the board's right edge: the picked
// element's panel, or the prompt to pick one while Edit has nothing picked. It
// takes no width from the board, so nothing on the board moves as it opens or
// closes; the board keeps fit, zoom and focus to the part it leaves.

import type { HistoryStep } from './boardHistory';
import { ElementPanel, EmptyElementPanel } from './ElementPanel';
import type { CanvasFrame } from '@droidex/protocol';
import type { ElementEditor } from './useElementEditor';

/** The strip of the board's right edge the panel covers: its `w-sidebar` and the `space-2` beside it. */
export const ELEMENT_PANEL_COVER_PX = 280 + 8;

export function ElementColumn({
  editor,
  frames,
  editing,
  onHistory,
  onLeave,
}: {
  editor: ElementEditor;
  frames: readonly CanvasFrame[];
  /** The board is in Edit, so the panel stands even with nothing picked. */
  editing: boolean;
  onHistory: (step: HistoryStep) => boolean;
  /** Escape from the panel hands the keyboard to the board. */
  onLeave: () => void;
}) {
  const { selection } = editor;
  if (!selection) return editing ? <EmptyElementPanel /> : null;
  return (
    <ElementPanel
      ref={editor.panel}
      selection={selection}
      frameName={
        frames.find((frame) => frame.designId === selection.draft.element.designId)?.name ?? ''
      }
      pathNote={editor.path.note}
      refusal={editor.refusal}
      tokens={editor.tokens}
      mode={editor.mode}
      onPreview={editor.preview}
      onRevert={editor.revert}
      onCommit={editor.commit}
      onPreviewText={editor.previewText}
      onRevertText={editor.revertText}
      onCommitText={editor.commitText}
      onHistory={onHistory}
      onLeave={onLeave}
    />
  );
}
