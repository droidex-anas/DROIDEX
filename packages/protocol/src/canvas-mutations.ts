import type { z } from 'zod/v3';
import type {
  arrangeFramesInputSchema,
  createFramesInputSchema,
  removeFramesInputSchema,
  renameFrameInputSchema,
  reorderFramesInputSchema,
  revisionPageSchema,
  setFrameHiddenInputSchema,
  switchRevisionInputSchema,
  undoRemovalInputSchema,
  writeFilesInputSchema,
} from './wire/canvasInputs.js';
import type {
  canvasErrorCodeSchema,
  canvasErrorSchema,
  revisionDiffSchema,
  revisionSummarySchema,
} from './wire/canvas.js';

export type CreateFramesInput = z.infer<typeof createFramesInputSchema>;
export type WriteFilesInput = z.infer<typeof writeFilesInputSchema>;
export type ArrangeFramesInput = z.infer<typeof arrangeFramesInputSchema>;

export type RevisionSummary = z.infer<typeof revisionSummarySchema>;

/** What the manifest's commit index holds for every committed revision. */
export type RevisionCommit = Omit<Extract<RevisionSummary, { state: 'damaged' }>, 'state'>;
export type RevisionAuthor = RevisionCommit['author'];

export type RevisionDiff = z.infer<typeof revisionDiffSchema>;
export type RevisionPage = z.infer<typeof revisionPageSchema>;
export type SwitchRevisionInput = z.infer<typeof switchRevisionInputSchema>;
export type RemoveFramesInput = z.infer<typeof removeFramesInputSchema>;
export type UndoRemovalInput = z.infer<typeof undoRemovalInputSchema>;
export type RenameFrameInput = z.infer<typeof renameFrameInputSchema>;
export type SetFrameHiddenInput = z.infer<typeof setFrameHiddenInputSchema>;

/** The whole stacking order, back to front, naming each frame on the canvas once. */
export type ReorderFramesInput = z.infer<typeof reorderFramesInputSchema>;

export type CanvasErrorCode = z.infer<typeof canvasErrorCodeSchema>;
export type CanvasError = z.infer<typeof canvasErrorSchema>;
