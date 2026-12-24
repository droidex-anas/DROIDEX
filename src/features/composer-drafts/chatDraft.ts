import { createContext, useCallback } from 'react';
import { useStoreApi, useStoreDispatch } from '../../hooks/useStore';
import { composerDraftKey, type ComposerDraft, type ComposerDraftPatch } from './composerDrafts';
import { composerDraftStagingEntry } from './composerDraftStaging';
import { toast } from '../../lib/toast';

/** `beside` is the element that was used; the composer nearest to it takes the focus. */
export type EditChatDraft = (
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
      const composer = nearestComposer(beside);
      composer?.focus();
      // A question to the user can cover the draft, which then changes unseen.
      if (composer?.closest('[hidden]')) toast.success('Added to your next prompt');
    },
    [appSessionId, dispatch, store],
  );
}

// Several chats can be on screen, each with its composer beside its transcript.
function nearestComposer(beside: Element | null): HTMLElement | null {
  for (let around = beside; around; around = around.parentElement) {
    const composer = around.querySelector<HTMLElement>('[role="textbox"][aria-label="Prompt"]');
    if (composer) return composer;
  }
  return null;
}

/** Adds a part of the chat to what the draft replies to; one already there is not added twice. */
export function withQuote(
  text: string,
  reply: string,
): (draft: ComposerDraft) => ComposerDraftPatch {
  const quote = { text, quoted: true, ...(reply && { reply }) };
  return ({ pastedTexts }) =>
    pastedTexts.some((pasted) => pasted.text === text && pasted.reply === quote.reply)
      ? {}
      : { pastedTexts: [...pastedTexts, { ...quote, id: crypto.randomUUID() }] };
}
