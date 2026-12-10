import type { AppState } from '../../hooks/useStore';
import { desktopApi } from '../../lib/desktop';
import { allComposerDraftAttachmentPaths } from './composerDrafts';

/** Boot retention for every attachment a hydrated draft or queued prompt still names. */
export function retainedComposerAttachmentPaths(state: AppState): string[] {
  const queued = Object.values(state.promptQueue).flatMap((prompts) =>
    prompts.flatMap((prompt) => prompt.files),
  );
  return [...new Set([...allComposerDraftAttachmentPaths(state.composerDrafts), ...queued])];
}

export async function reconcilePersistedComposerDrafts(state: AppState): Promise<void> {
  await desktopApi()?.reconcileDraftAttachments(retainedComposerAttachmentPaths(state));
}
