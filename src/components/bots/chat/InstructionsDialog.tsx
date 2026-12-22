import { useState } from 'react';
import { Button } from '../../ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../ui/Dialog';
import { openDialog, saveInstructions, type BotChatState } from './chatStore';
import { INSTRUCTIONS_LIMIT } from './types';

const COUNT = new Intl.NumberFormat();

/** Your standing rules for the bot, in your own words, as in Dots. */
export function InstructionsDialog({ chat }: { chat: BotChatState }) {
  const [text, setText] = useState(chat.instructions);
  const close = () => {
    openDialog(null);
  };

  return (
    <Dialog onClose={close} size="content">
      <div className="flex items-baseline justify-between gap-4">
        <DialogTitle>Instructions</DialogTitle>
        <p className="text-caption tabular-nums text-muted" aria-live="polite">
          {COUNT.format(text.length)} / {COUNT.format(INSTRUCTIONS_LIMIT)}
        </p>
      </div>
      <DialogBody>
        <textarea
          value={text}
          rows={14}
          maxLength={INSTRUCTIONS_LIMIT}
          aria-label="Instructions"
          placeholder="Tell it how you like things done."
          onChange={(event) => {
            setText(event.target.value);
          }}
          className="mt-2 w-full resize-none rounded-md bg-field px-3 py-2.5 text-body-lg text-primary placeholder:text-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring"
        />
        <p className="mt-2 text-caption text-muted">
          These build on {chat.name}&apos;s defaults. It may suggest changes based on your chats.
        </p>
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={text === chat.instructions}
          onClick={() => {
            saveInstructions(text);
          }}
        >
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}
