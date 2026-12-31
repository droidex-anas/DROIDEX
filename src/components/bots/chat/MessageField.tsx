import { lazy, Suspense, useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { ArrowUp } from '@droidex/icons';
import { BOT_MESSAGE_LIMIT } from '@droidex/protocol';
import type { ComposerDraftPastedText } from '../../../features/composer-drafts/composerDrafts';
import { useTeammateTags, type TeammateTags } from '../../../features/teammates/useTeammateTags';
import { toast } from '../../../lib/toast';
import { commitOwnedAttachments } from '../../composer/commitOwnedAttachments';
import type { ComposerHandle } from '../../composer/ComposerEditor';
import { Button } from '../../ui/Button';
import { AddToMessage } from './AddToMessage';
import {
  addPaste,
  editDraft,
  isBlank,
  restoreDraft,
  useAddFiles,
  useDraft,
  type Said,
} from './draft';
import { DraftFiles } from './MessageFiles';
import { useTeammateMenu } from './useTeammateMenu';
import { writeMessage } from './thread';

const MessageEditor = lazy(() => import('./MessageEditor'));
const NOTHING = { pasted: [], files: [], library: [] } satisfies Partial<Said>;
const NO_TEAMMATES: TeammateTags = { tags: [], offers: [] };

/**
 * Where you write to the bot, in its chat and beside a job: a plain rounded
 * field that grows with what you write, a plus for what goes along and a round send.
 */
export function MessageField({
  draftId,
  label,
  placeholder,
  wordsAlone = false,
  above,
  field,
  onReady,
  onOpenPaste,
  onSend,
}: {
  draftId: string;
  label: string;
  placeholder: string;
  /** Nothing goes along, so what you added waits for your next message. */
  wordsAlone?: boolean;
  /** What this goes with, over the words. */
  above?: ReactNode;
  field: RefObject<ComposerHandle | null>;
  /** The field has loaded and can take the focus. */
  onReady?: () => void;
  /** Opens something you pasted, where there is a better place than its own dialog. */
  onOpenPaste?: (paste: ComposerDraftPastedText) => void;
  /** Whether it went. What didn't go comes back into the field. */
  onSend: (said: Said) => Promise<boolean>;
}) {
  const draft = useDraft(draftId);
  const addFiles = useAddFiles(draftId);
  const frame = useRef<HTMLFormElement>(null);
  const { pasted, files, library } = wordsAlone ? NOTHING : draft;
  const empty = isBlank({ text: draft.text, pasted, files, library });

  const known = useTeammateTags();
  const taggable = wordsAlone ? NO_TEAMMATES : known;
  const teammates = taggable.tags;
  const mentions = useTeammateMenu(taggable, draft.text, field, frame);

  // Words the field did not see you type leave the caret before them.
  const caretToEnd = () => field.current?.select(Infinity);

  // A text the app put here is yours to finish.
  useEffect(() => {
    if (draft.started === 0) return;
    field.current?.select(Infinity);
    field.current?.focus();
  }, [draft.started, field]);

  const send = async () => {
    if (empty || draft.saving > 0) return;
    const text = draft.text.trim();
    const said = { text, pasted, files, library };
    if (writeMessage(said).length > BOT_MESSAGE_LIMIT) {
      toast.error(`A message can be up to ${BOT_MESSAGE_LIMIT.toLocaleString()} characters.`);
      return;
    }
    editDraft(draftId, wordsAlone ? { text: '' } : { text: '', ...NOTHING });
    if ((await commitOwnedAttachments([...files])) && (await onSend(said))) return;
    flushSync(() => {
      restoreDraft(draftId, said);
    });
    caretToEnd();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (mentions.onKeyDown(event)) return;
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    void send();
  };

  return (
    <form
      ref={frame}
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
      className="bot-field bg-elevated p-1.5"
    >
      {mentions.menu}
      {above}
      <DraftFiles
        draftId={draftId}
        pasted={pasted}
        files={files}
        library={library}
        onOpenPaste={onOpenPaste}
      />
      <div className="flex items-end gap-1">
        {!wordsAlone && (
          <AddToMessage
            draftId={draftId}
            frame={frame}
            field={field}
            teammates={teammates}
            onTeammate={mentions.tag}
          />
        )}
        <div className="min-h-control-md min-w-0 flex-1">
          <Suspense
            fallback={
              <p className="max-h-32 overflow-hidden whitespace-pre-wrap break-words px-2 py-1 text-prose text-muted">
                {draft.text || placeholder}
              </p>
            }
          >
            <MessageEditor
              ref={field}
              value={draft.text}
              ariaLabel={label}
              placeholder={placeholder}
              teammates={teammates}
              onChange={(text) => {
                editDraft(draftId, { text });
              }}
              onCaret={mentions.onCaret}
              onKeyDown={onKeyDown}
              onPasteFiles={(pasted) => {
                if (!wordsAlone) addFiles(pasted);
              }}
              onPasteLongText={(long) => {
                if (wordsAlone) field.current?.insert(long);
                else addPaste(draftId, long);
              }}
              onReady={() => {
                if (draft.text) caretToEnd();
                onReady?.();
              }}
            />
          </Suspense>
        </div>
        <Button
          type="submit"
          className="bot-accent-fill"
          variant="primary"
          shape="round"
          icon={ArrowUp}
          aria-label="Send"
          disabled={empty || draft.saving > 0}
        />
      </div>
    </form>
  );
}
