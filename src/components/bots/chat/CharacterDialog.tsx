import { useRef, useState } from 'react';
import { BOT_PERSONALITY_LIMIT, type BotSnapshot } from '@droidex/protocol';
import { bot } from '../../../features/bot/bot';
import { toast } from '../../../lib/toast';
import { Button } from '../../ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../ui/Dialog';
import { Field } from '../../ui/Field';
import { BotAvatar } from '../BotAvatar';
import { reactBot } from '../botReactions';
import { LookChooser, NameField } from './LookChooser';
import { accentOf, appearanceOf, lookOf, nameOf } from '../botView';
import { run } from './act';
import { BOT_ID, openDialog, setBotUi, useBotUi } from './botUi';
import { CURATED_LOOKS, sameLook } from './curatedLooks';

/** The big face in the dialog reacts on its own, not with every face of the bot. */
const DRAFT_ID = 'bot-draft';

/**
 * The bot's look, name and manner, as in Dots: its face large and live, the
 * name edited where it reads, hand-picked looks to choose from, and "+" to
 * build one part by part. Nothing changes until Save.
 */
export function CharacterDialog({ snapshot }: { snapshot: BotSnapshot }) {
  // What you opened it on: a change from elsewhere meanwhile is not saved over.
  const [saved] = useState(snapshot);
  const savedLook = lookOf(saved);
  const savedName = nameOf(saved);
  const savedPersonality = saved.profile.personality ?? '';
  const { yours: built } = useBotUi();
  const [look, setLook] = useState(savedLook);
  const [name, setName] = useState(savedName);
  const [personality, setPersonality] = useState(savedPersonality);
  const [revision, setRevision] = useState(saved.profile.revision);
  const [saving, setSaving] = useState(false);
  const buildButton = useRef<HTMLButtonElement>(null);

  const yours = [
    ...(CURATED_LOOKS.some((curated) => sameLook(curated, savedLook)) ? [] : [savedLook]),
    ...built,
  ].filter((mine, index, all) => all.findIndex((other) => sameLook(other, mine)) === index);

  const trimmed = name.trim();
  const manner = personality.trim();
  const changes = {
    ...(!sameLook(look, savedLook) && { appearance: appearanceOf(look, accentOf(saved)) }),
    ...(trimmed !== savedName && { name: trimmed }),
    ...(manner !== savedPersonality && { personality: manner || null }),
  };
  const close = () => {
    openDialog(null);
  };
  const save = async () => {
    setSaving(true);
    const done = await run(bot.updateProfile({ expectedRevision: revision, changes }));
    setSaving(false);
    if (!done.ok) {
      toast.error(done.message);
      // Only what you changed is sent, so saving again keeps what changed meanwhile.
      setRevision(done.current?.revision ?? revision);
      return;
    }
    if (!CURATED_LOOKS.some((curated) => sameLook(curated, look)))
      setBotUi({ yours: [look, ...built] });
    close();
    reactBot(BOT_ID, { kind: 'hop' });
  };

  return (
    <Dialog onClose={close} size="form" initialFocusRef={buildButton}>
      <DialogTitle className="sr-only">Character</DialogTitle>
      <div className="flex flex-col items-center pt-2">
        <BotAvatar look={look} mood="idle" size={96} botId={DRAFT_ID} interactive />
        <NameField name={name} onName={setName} />
      </div>
      <DialogBody className="mt-5 flex flex-col gap-4">
        <LookChooser
          look={look}
          yours={yours}
          buildRef={buildButton}
          onLook={(next, isBuilt) => {
            setLook(next);
            if (!isBuilt) reactBot(DRAFT_ID, { kind: 'nod' });
          }}
        />
        <Field label="Personality">
          <textarea
            value={personality}
            rows={2}
            maxLength={BOT_PERSONALITY_LIMIT}
            aria-label="Personality"
            placeholder="How should it sound? Warm and brief, say."
            onChange={(event) => {
              setPersonality(event.target.value);
            }}
            className="field-sizing-content max-h-32 w-full resize-none rounded-md bg-field px-3 py-2 text-body-lg text-primary placeholder:text-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring"
          />
        </Field>
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button
          variant="primary"
          loading={saving}
          disabled={Object.keys(changes).length === 0 || !trimmed}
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
