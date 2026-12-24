import { createContext, useCallback } from 'react';
import { useStoreApi, useStoreDispatch } from '../../hooks/useStore';
import { composerDraftKey, type ComposerDraft, type ComposerDraftPatch } from './composerDrafts';
import { composerDraftStagingEntry } from './composerDraftStaging';

/** `beside` is the element that was used; its own tile's composer takes the focus. */
type EditChatDraft = (
  beside: Element | null,
  update: (draft: ComposerDraft) => ComposerDraftPatch,
) => void;

/** How something in a transcript adds to that chat's draft, where there is a composer. */
export const ChatDraftContext = createContext<EditChatDraft | null>(null);

export function useEditChatDraft(appSessionId: string | null): EditChatDraft {
  const store = useStoreApi();
  const dispatch = useStoreDispatch();
  return useCallback(
    (beside, update) => {
      const key = composerDraftKey(appSessionId, null);
      if (!key) return;
      const nextSequence = store.getState().composerDrafts[key]?.nextSequence;
      // A prompt being sent right now must not take this addition down with it.
      composerDraftStagingEntry(key, nextSequence).revision += 1;
      dispatch({ type: 'COMPOSER_EDIT', key, update });
      beside
        ?.closest('[data-tile-id]')
        ?.querySelector<HTMLElement>('[role="textbox"][aria-label="Prompt"]')
        ?.focus();
    },
    [appSessionId, dispatch, store],
  );
}
