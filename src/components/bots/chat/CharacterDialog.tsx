import { useRef, useState } from 'react';
import { Button } from '../../ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../ui/Dialog';
import { BotAvatar } from '../BotAvatar';
import { reactBot } from '../botReactions';
import { LookChooser, NameField } from './LookChooser';
import { openDialog, saveCharacter, type BotChatState } from './chatStore';
import { CURATED_LOOKS, sameLook } from './curatedLooks';

/** The big face in the dialog reacts on its own, not with every face of the bot. */
const DRAFT_ID = 'bot-draft';

/**
 * The bot's look and name, as in Dots: its face large and live, the name
 * edited where it reads, hand-picked looks to choose from, and "+" to build
 * one part by part. Nothing changes until Save.
 */
export function CharacterDialog({ chat }: { chat: BotChatState }) {
  const [look, setLook] = useState(chat.look);
  const [name, setName] = useState(chat.name);
  const [built, setBuilt] = useState(false);
  const buildButton = useRef<HTMLButtonElement>(null);

  const yours = [
    ...(CURATED_LOOKS.some((curated) => sameLook(curated, chat.look)) ? [] : [chat.look]),
    ...chat.yours,
  ].filter((mine, index, all) => all.findIndex((other) => sameLook(other, mine)) === index);

  const trimmed = name.trim();
  const changed = !sameLook(look, chat.look) || trimmed !== chat.name;
  const close = () => {
    openDialog(null);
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
            setBuilt(isBuilt);
            if (!isBuilt) reactBot(DRAFT_ID, { kind: 'nod' });
          }}
        />
      </DialogBody>
      <DialogActions>
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={!changed || !trimmed}
          onClick={() => {
            saveCharacter(look, trimmed, built);
          }}
        >
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}
