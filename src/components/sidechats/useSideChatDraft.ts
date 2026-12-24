import { useCallback, useRef, type RefObject } from 'react';
import type { EditChatDraft } from '../../features/composer-drafts/chatDraft';
import {
  EMPTY_COMPOSER_DRAFT,
  type ComposerDraft,
  type ComposerDraftKey,
} from '../../features/composer-drafts/composerDrafts';
import { useStoreDispatch, useStoreSelector } from '../../hooks/useStore';

export interface SideChatDraft {
  /** A side chat's draft holds only words and quotes. */
  draft: ComposerDraft;
  edit: EditChatDraft;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
}

/** What is being written to a side chat, kept with every other unsent draft. */
export function useSideChatDraft(key: ComposerDraftKey): SideChatDraft {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const dispatch = useStoreDispatch();
  const draft = useStoreSelector((state) => state.composerDrafts[key] ?? EMPTY_COMPOSER_DRAFT);
  const edit = useCallback<EditChatDraft>(
    (_beside, update) => {
      dispatch({ type: 'COMPOSER_EDIT', key, update });
      fieldRef.current?.focus();
    },
    [dispatch, key],
  );
  return { draft, edit, fieldRef };
}
