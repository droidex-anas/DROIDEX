import { discardAttachment, discardImage } from '../../lib/desktop';
import type { AppState } from '../../hooks/useStore';
import { deleteComposerDraftStaging, rekeyComposerDraftStaging } from './composerDraftStaging';

// Reducers own the keyed records; this settles the non-serializable work and owned
// object references a removed record leaves behind. A record moved draft->chat is
// the same object under its new key, so it is not a removal.
export function settleComposerDraftLifecycle(previous: AppState, next: AppState): void {
  if (previous.composerDraftAliases !== next.composerDraftAliases) {
    for (const [from, to] of Object.entries(next.composerDraftAliases)) {
      if (to && previous.composerDraftAliases[from] !== to) rekeyComposerDraftStaging(from, to);
    }
  }
  if (previous.composerDrafts === next.composerDrafts) return;
  for (const [key, draft] of Object.entries(previous.composerDrafts)) {
    if (!draft || key in next.composerDrafts || next.composerDraftAliases[key]) continue;
    deleteComposerDraftStaging(key);
    for (const image of draft.images) void discardImage(image.path);
    for (const file of draft.pastedFiles) void discardAttachment(file.path);
  }
}
