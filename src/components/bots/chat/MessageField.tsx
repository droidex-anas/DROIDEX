import { lazy, Suspense, useRef, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { ArrowUp } from '@droidex/icons';
import { BOT_MESSAGE_LIMIT } from '@droidex/protocol';
import { toast } from '../../../lib/toast';
import { commitOwnedAttachments } from '../../composer/commitOwnedAttachments';
import type { ComposerHandle } from '../../composer/ComposerEditor';
import { Button } from '../../ui/Button';
import { AddToMessage } from './AddToMessage';
import { editDraft, restoreDraft, useAddFiles, useDraft, type Said } from './draft';
import { DraftFiles } from './MessageFiles';

const MessageEditor = lazy(() => import('./MessageEditor'));
const NOTHING = { files: [], library: [] } satisfies Partial<Said>;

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
  /** Whether it went. What didn't go comes back into the field. */
  onSend: (said: Said) => Promise<boolean>;
}) {
  const draft = useDraft(draftId);
  const addFiles = useAddFiles(draftId);
  const frame = useRef<HTMLFormElement>(null);
  const { files, library } = wordsAlone ? NOTHING : draft;
  const empty = !draft.text.trim() && files.length + library.length === 0;

  // Words the field did not see you type leave the caret before them.
  const caretToEnd = () => field.current?.select(Infinity);

  const send = async () => {
    if (empty || draft.saving > 0) return;
    const text = draft.text.trim();
    if (text.length > BOT_MESSAGE_LIMIT) {
      toast.error(`A message can be up to ${BOT_MESSAGE_LIMIT.toLocaleString()} characters.`);
      return;
    }
    editDraft(draftId, wordsAlone ? { text: '' } : { text: '', ...NOTHING });
    if ((await commitOwnedAttachments([...files])) && (await onSend({ text, files, library })))
      return;
    flushSync(() => {
      restoreDraft(draftId, { text, files, library });
    });
    caretToEnd();
  };

  const onKeyDown = (event: KeyboardEvent) => {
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
      {above}
      <DraftFiles draftId={draftId} files={files} library={library} />
      <div className="flex items-end gap-1">
        {!wordsAlone && <AddToMessage draftId={draftId} frame={frame} field={field} />}
        <div className="min-h-control-md min-w-0 flex-1">
          <Suspense
            fallback={
              <p className="truncate px-2 py-1 text-prose text-muted">
                {draft.text || placeholder}
              </p>
            }
          >
            <MessageEditor
              ref={field}
              value={draft.text}
              ariaLabel={label}
              placeholder={placeholder}
              onChange={(text) => {
                editDraft(draftId, { text });
              }}
              onKeyDown={onKeyDown}
              onPasteFiles={(pasted) => {
                if (!wordsAlone) addFiles(pasted);
              }}
              onPasteLongText={(pasted) => field.current?.insert(pasted)}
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
