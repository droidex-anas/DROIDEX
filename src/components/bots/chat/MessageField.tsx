import {
  useRef,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { ArrowUp } from '@droidex/icons';
import { BOT_MESSAGE_LIMIT } from '@droidex/protocol';
import { commitOwnedAttachments } from '../../composer/commitOwnedAttachments';
import { Button } from '../../ui/Button';
import { AddToMessage } from './AddToMessage';
import { editDraft, restoreDraft, useAddFiles, useDraft, type Said } from './draft';
import { DraftFiles } from './MessageFiles';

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
  onSend,
}: {
  draftId: string;
  label: string;
  placeholder: string;
  /** Nothing goes along, so what you added waits for your next message. */
  wordsAlone?: boolean;
  /** What this goes with, over the words. */
  above?: ReactNode;
  field: RefObject<HTMLTextAreaElement | null>;
  /** Whether it went. What didn't go comes back into the field. */
  onSend: (said: Said) => Promise<boolean>;
}) {
  const draft = useDraft(draftId);
  const addFiles = useAddFiles(draftId);
  const frame = useRef<HTMLFormElement>(null);
  const { files, library } = wordsAlone ? NOTHING : draft;
  const empty = !draft.text.trim() && files.length + library.length === 0;

  const send = async () => {
    if (empty || draft.saving > 0) return;
    const text = draft.text.trim();
    editDraft(draftId, wordsAlone ? { text: '' } : { text: '', ...NOTHING });
    if ((await commitOwnedAttachments([...files])) && (await onSend({ text, files, library })))
      return;
    restoreDraft(draftId, { text, files, library });
  };

  const onPaste = (event: ClipboardEvent) => {
    const pasted = Array.from(event.clipboardData.files);
    if (pasted.length === 0) return;
    event.preventDefault();
    addFiles(pasted);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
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
      className="rounded-2xl bg-elevated p-1.5"
    >
      {above}
      <DraftFiles draftId={draftId} files={files} library={library} />
      <div className="flex items-end gap-1">
        {!wordsAlone && <AddToMessage draftId={draftId} frame={frame} field={field} />}
        <textarea
          ref={field}
          value={draft.text}
          rows={1}
          maxLength={BOT_MESSAGE_LIMIT}
          aria-label={label}
          placeholder={placeholder}
          onChange={(event) => {
            editDraft(draftId, { text: event.target.value });
          }}
          onKeyDown={onKeyDown}
          onPaste={wordsAlone ? undefined : onPaste}
          className="field-sizing-content max-h-32 min-h-control-md min-w-0 flex-1 resize-none bg-transparent px-2 py-1 text-prose text-primary placeholder:text-muted focus-visible:outline-none"
        />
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
