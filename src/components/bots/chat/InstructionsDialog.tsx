import { useState } from 'react';
import { BOT_INSTRUCTIONS_LIMIT, type BotSnapshot } from '@droidex/protocol';
import { bot } from '../../../features/bot/bot';
import { toast } from '../../../lib/toast';
import { Button } from '../../ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../ui/Dialog';
import { nameOf } from '../botView';
import { run } from './act';
import { openDialog } from './botUi';

const COUNT = new Intl.NumberFormat();

/** Your standing rules for the bot, in your own words, as in Dots. */
export function InstructionsDialog({ snapshot }: { snapshot: BotSnapshot }) {
  /** What yours would replace. */
  const [saved, setSaved] = useState(snapshot.instructions);
  const [text, setText] = useState(saved.text);
  const [saving, setSaving] = useState(false);
  const [changedSince, setChangedSince] = useState(false);
  const close = () => {
    openDialog(null);
  };

  const save = async () => {
    setSaving(true);
    const done = await run(bot.updateInstructions({ expectedRevision: saved.revision, text }));
    setSaving(false);
    if (done.ok) {
      close();
      return;
    }
    const { revision, text: newer } = done.current ?? {};
    if (revision === undefined || newer === undefined) {
      toast.error(done.message);
      return;
    }
    setSaved({ ...saved, revision, text: newer });
    setChangedSince(true);
  };

  return (
    <Dialog onClose={close} size="content">
      <div className="flex items-baseline justify-between gap-4">
        <DialogTitle>Instructions</DialogTitle>
        <p className="text-caption tabular-nums text-muted" aria-live="polite">
          {COUNT.format(text.length)} / {COUNT.format(BOT_INSTRUCTIONS_LIMIT)}
        </p>
      </div>
      <DialogBody>
        <textarea
          value={text}
          rows={14}
          maxLength={BOT_INSTRUCTIONS_LIMIT}
          aria-label="Instructions"
          placeholder="Tell it how you like things done."
          onChange={(event) => {
            setText(event.target.value);
          }}
          className="mt-2 w-full resize-none rounded-md bg-field px-3 py-2.5 text-body-lg text-primary placeholder:text-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring"
        />
        {changedSince ? (
          <div role="alert" className="mt-2 text-caption text-secondary">
            These changed while you were writing. Saving yours replaces this:
            <p className="mt-1 max-h-24 overflow-y-auto whitespace-pre-wrap rounded-md bg-elevated px-3 py-2">
              {saved.text || 'Nothing'}
            </p>
          </div>
        ) : (
          <p className="mt-2 text-caption text-muted">
            These build on {nameOf(snapshot)}&apos;s defaults.
          </p>
        )}
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button
          variant="primary"
          loading={saving}
          disabled={text === saved.text}
          onClick={() => {
            void save();
          }}
        >
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}
