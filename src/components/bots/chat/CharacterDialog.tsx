import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Plus } from '@droidex/icons';
import type { BotLook } from '@droidex/protocol';
import { Button } from '../../ui/Button';
import { Dialog, DialogActions, DialogBody, DialogTitle } from '../../ui/Dialog';
import { cn } from '../../ui/cn';
import { BotAvatar } from '../BotAvatar';
import { BotLookPickers } from '../BotLookPickers';
import { reactBot } from '../botReactions';
import { openDialog, saveCharacter, type BotChatState } from './chatStore';
import { CURATED_LOOKS, sameLook } from './curatedLooks';

const NAME_LIMIT = 24;
/** The big face in the dialog reacts on its own, not with every face of the bot. */
const DRAFT_ID = 'chief-of-staff-draft';

/**
 * The bot's look and name, as in Dots: its face large and live, the name
 * edited where it reads, hand-picked looks to choose from, and "+" to build
 * one part by part. Nothing changes until Save.
 */
export function CharacterDialog({ chat }: { chat: BotChatState }) {
  const [look, setLook] = useState(chat.look);
  const [name, setName] = useState(chat.name);
  const [building, setBuilding] = useState(false);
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

  const pick = (next: BotLook) => {
    setLook(next);
    setBuilt(false);
    reactBot(DRAFT_ID, { kind: 'nod' });
  };

  return (
    <Dialog onClose={close} size="form" initialFocusRef={buildButton}>
      <DialogTitle className="sr-only">Character</DialogTitle>
      <div className="flex flex-col items-center pt-2">
        <BotAvatar look={look} mood="idle" size={96} botId={DRAFT_ID} interactive />
        <input
          value={name}
          maxLength={NAME_LIMIT}
          aria-label="Name"
          placeholder="Name"
          spellCheck={false}
          onChange={(event) => {
            setName(event.target.value);
          }}
          className="field-sizing-content mt-3 min-w-24 max-w-full rounded-md bg-transparent px-2 text-center text-title text-primary transition-colors duration-quick ease-out placeholder:text-muted hover:bg-elevated focus-visible:bg-elevated focus-visible:outline-none"
        />
      </div>
      <DialogBody className="mt-5 flex flex-col gap-4">
        {yours.length > 0 && <LookGroup legend="Yours" looks={yours} value={look} onPick={pick} />}
        <LookGroup
          legend="Looks"
          looks={CURATED_LOOKS}
          value={look}
          onPick={pick}
          lead={
            <button
              ref={buildButton}
              type="button"
              aria-label="Build your own"
              aria-expanded={building}
              title="Build your own"
              onClick={() => {
                setBuilding((open) => !open);
              }}
              className={cn(
                'flex size-16 items-center justify-center rounded-lg text-secondary transition-colors duration-quick ease-out hover:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring',
                building ? 'bg-active text-primary' : 'bg-elevated hover:bg-active',
              )}
            >
              <Plus className="size-icon-lg" aria-hidden="true" />
            </button>
          }
        />
        <div className="expand-rows" data-open={building || undefined}>
          <div className="min-h-0 overflow-hidden">
            <div className="flex flex-col gap-3 pt-1" inert={!building}>
              <BotLookPickers
                compact
                value={look}
                onChange={(next) => {
                  setLook(next);
                  setBuilt(true);
                }}
              />
            </div>
          </div>
        </div>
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

function LookGroup({
  legend,
  looks,
  value,
  onPick,
  lead,
}: {
  legend: string;
  looks: BotLook[];
  value: BotLook;
  onPick: (look: BotLook) => void;
  lead?: ReactNode;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const picked = looks.findIndex((look) => sameLook(look, value));

  // A radio group: the arrows move the choice and the focus together.
  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const onRadio = event.target instanceof HTMLElement && event.target.role === 'radio';
    if (step === undefined || !onRadio) return;
    event.preventDefault();
    const next = (Math.max(0, picked) + step + looks.length) % looks.length;
    onPick(looks[next]);
    buttons.current[next]?.focus();
  };

  return (
    <div>
      <p className="text-label text-secondary">{legend}</p>
      <div
        role="radiogroup"
        aria-label={legend}
        onKeyDown={onKeyDown}
        className="mt-1.5 flex flex-wrap gap-1.5"
      >
        {lead}
        {looks.map((look, index) => (
          <button
            key={`${look.shape}-${look.hue}-${look.eyes}-${String(look.head)}-${String(look.face)}-${String(look.tilt)}`}
            ref={(button) => {
              buttons.current[index] = button;
            }}
            type="button"
            role="radio"
            aria-checked={index === picked}
            aria-label={`${look.hue} ${look.shape}`}
            tabIndex={index === Math.max(0, picked) ? 0 : -1}
            onClick={() => {
              onPick(look);
            }}
            className={cn(
              'flex size-16 items-end justify-center rounded-lg pb-2.5 transition-colors duration-quick ease-out focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring',
              index === picked ? 'bg-active' : 'hover:bg-elevated',
            )}
          >
            <BotAvatar look={look} mood="idle" size={44} />
          </button>
        ))}
      </div>
    </div>
  );
}
