import { useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { Plus } from '@droidex/icons';
import { BOT_NAME_LIMIT, type BotLook } from '@droidex/protocol';
import { Button } from '../../ui/Button';
import { cn } from '../../ui/cn';
import { BotAvatar } from '../BotAvatar';
import { BotLookPickers } from '../BotLookPickers';
import { CURATED_LOOKS, sameLook } from './curatedLooks';

/** The bot's name, edited right where it reads under its face. */
export function NameField({ name, onName }: { name: string; onName: (name: string) => void }) {
  return (
    <input
      value={name}
      maxLength={BOT_NAME_LIMIT}
      aria-label="Name"
      placeholder="Name"
      spellCheck={false}
      onChange={(event) => {
        onName(event.target.value);
      }}
      className="field-sizing-content mt-3 min-w-24 max-w-full rounded-md bg-transparent px-2 text-center text-heading text-primary transition-colors duration-quick ease-out placeholder:text-muted hover:bg-elevated focus-visible:bg-elevated focus-visible:outline-none"
    />
  );
}

/** Hand-picked looks to choose from, or build one part by part. */
export function LookChooser({
  look,
  yours,
  buildRef,
  onLook,
}: {
  look: BotLook;
  /** Looks you built before. */
  yours: BotLook[];
  buildRef: RefObject<HTMLButtonElement | null>;
  onLook: (look: BotLook, built: boolean) => void;
}) {
  const [building, setBuilding] = useState(false);
  // Two dozen live faces, so they are drawn only once you ask for them.
  const [built, setBuilt] = useState(false);
  const pick = (next: BotLook) => {
    onLook(next, false);
  };
  return (
    <>
      {yours.length > 0 && <LookGroup legend="Yours" looks={yours} value={look} onPick={pick} />}
      <LookGroup
        legend="Looks"
        looks={CURATED_LOOKS}
        value={look}
        onPick={pick}
        action={
          <Button
            ref={buildRef}
            size="sm"
            icon={Plus}
            aria-expanded={building}
            onClick={() => {
              setBuilt(true);
              setBuilding((open) => !open);
            }}
          >
            Build your own
          </Button>
        }
      />
      <div className="expand-rows" data-open={building || undefined}>
        <div className="min-h-0 overflow-hidden">
          <div className="flex flex-col gap-3 pt-1" inert={!building}>
            {built && (
              <BotLookPickers
                value={look}
                onChange={(next) => {
                  onLook(next, true);
                }}
              />
            )}
          </div>
        </div>
      </div>
    </>
  );
}

function LookGroup({
  legend,
  looks,
  value,
  onPick,
  action,
}: {
  legend: string;
  looks: BotLook[];
  value: BotLook;
  onPick: (look: BotLook) => void;
  action?: ReactNode;
}) {
  return (
    <div>
      <div className="flex min-h-control-sm items-center justify-between">
        <p className="text-body text-secondary">{legend}</p>
        {action}
      </div>
      <LookRadios
        label={legend}
        looks={looks}
        value={value}
        onPick={onPick}
        className="bot-columns-looks mt-2 gap-1"
      />
    </div>
  );
}

/** Looks side by side; pick one by seeing it. */
export function LookRadios({
  label,
  looks,
  value,
  onPick,
  className,
}: {
  label: string;
  looks: BotLook[];
  value: BotLook;
  onPick: (look: BotLook) => void;
  /** How the looks are laid out. */
  className: string;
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
    <div role="radiogroup" aria-label={label} onKeyDown={onKeyDown} className={className}>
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
            'flex h-16 w-full items-end justify-center rounded-lg pb-1.5 transition-colors duration-quick ease-out focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring',
            index === picked ? 'bg-active' : 'hover:bg-elevated',
          )}
        >
          <BotAvatar look={look} mood="idle" size={44} />
        </button>
      ))}
    </div>
  );
}
