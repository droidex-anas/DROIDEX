import type { ClipboardEvent, KeyboardEvent, ReactNode, RefObject } from 'react';
import { ArrowUp, Plus } from '@droidex/icons';
import { BOT_MESSAGE_LIMIT } from '@droidex/protocol';
import { pickFiles } from '../../../lib/desktop';
import { commitOwnedAttachments } from '../../composer/commitOwnedAttachments';
import { Button } from '../../ui/Button';
import { Tooltip } from '../../ui/Tooltip';
import { addPaths, editDraft, readDraft, removeFile, useAddFiles, useDraft } from './draft';
import { DraftFiles } from './MessageFiles';

/**
 * Where you write to the bot, in its chat and beside a job: a plain rounded
 * field that grows with what you write, a plus for files and a round send.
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
  /** Takes no files, so the ones you added wait for your next message. */
  wordsAlone?: boolean;
  /** What this goes with, over the words. */
  above?: ReactNode;
  field: RefObject<HTMLTextAreaElement | null>;
  /** Whether it went. What didn't go comes back into the field. */
  onSend: (text: string, files: readonly string[]) => Promise<boolean>;
}) {
  const draft = useDraft(draftId);
  const addFiles = useAddFiles(draftId);
  const files = wordsAlone ? [] : draft.files;
  const empty = !draft.text.trim() && files.length === 0;

  const send = async () => {
    if (empty || draft.saving > 0) return;
    const text = draft.text.trim();
    editDraft(draftId, wordsAlone ? { text: '' } : { text: '', files: [] });
    if ((await commitOwnedAttachments([...files])) && (await onSend(text, files))) return;
    // Back where you wrote it, unless you are already writing the next one.
    if (!readDraft(draftId).text) editDraft(draftId, { text });
    addPaths(draftId, files);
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
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
      className="rounded-2xl bg-elevated p-1.5"
    >
      {above}
      <DraftFiles
        files={files}
        onRemove={(path) => {
          removeFile(draftId, path);
        }}
      />
      <div className="flex items-end gap-1">
        {!wordsAlone && (
          <Tooltip label="Add photos or files">
            <Button
              shape="round"
              icon={Plus}
              aria-label="Add photos or files"
              onClick={() => {
                void pickFiles().then((paths) => {
                  addPaths(draftId, paths);
                  field.current?.focus();
                });
              }}
            />
          </Tooltip>
        )}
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
