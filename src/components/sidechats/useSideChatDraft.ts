import { useCallback, useRef, useState, type RefObject } from 'react';
import type { EditChatDraft } from '../../features/composer-drafts/chatDraft';
import {
  EMPTY_COMPOSER_DRAFT,
  type ComposerDraft,
} from '../../features/composer-drafts/composerDrafts';
import { splitPastedTexts } from '../../lib/pastedText';

export interface SideChatDraft {
  /** A side chat's draft holds only words and quotes. */
  draft: ComposerDraft;
  edit: EditChatDraft;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
}

/** What is being written to a side chat; `prompt` is a question handed back unsent. */
export function useSideChatDraft(prompt = ''): SideChatDraft {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState<ComposerDraft>(() => {
    const { text, pastedTexts } = splitPastedTexts(prompt);
    return {
      ...EMPTY_COMPOSER_DRAFT,
      text,
      pastedTexts: pastedTexts.map((pasted) => ({ ...pasted, id: crypto.randomUUID() })),
    };
  });
  const edit = useCallback<EditChatDraft>((_beside, update) => {
    setDraft((current) => ({ ...current, ...update(current) }));
    fieldRef.current?.focus();
  }, []);
  return { draft, edit, fieldRef };
}
