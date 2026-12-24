import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Check, RefreshCw } from '@droidex/icons';
import {
  BOT_EYES,
  BOT_FACE_EXTRAS,
  BOT_HEAD_EXTRAS,
  BOT_HUES,
  BOT_SHAPES,
  rerollPart,
  type BotLook,
  type BotLookPart,
} from '@droidex/protocol';
import { Button } from '../ui/Button';
import { cn } from '../ui/cn';
import { BotAvatar } from './BotAvatar';

function optionName(option: string | null): string {
  if (option === null) return 'None';
  const words = option.replace('-', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Every part of a bot's look, each picked by seeing the bot wear it. */
export function BotLookPickers({
  value,
  onChange,
}: {
  value: BotLook;
  onChange: (look: BotLook) => void;
}) {
  const reroll = (part: BotLookPart) => () => {
    onChange(rerollPart(value, part));
  };
  return (
    <>
      <PickerRow
        legend="Shape"
        options={BOT_SHAPES}
        value={value.shape}
        onPick={(shape) => {
          onChange({ ...value, shape });
        }}
        onReroll={reroll('shape')}
      >
        {(shape, picked) => (
          <Tile picked={picked}>
            <BotAvatar look={{ ...value, shape, tilt: 0 }} mood="idle" size={34} />
          </Tile>
        )}
      </PickerRow>
      <PickerRow
        legend="Colour"
        options={BOT_HUES}
        value={value.hue}
        onPick={(hue) => {
          onChange({ ...value, hue });
        }}
        onReroll={reroll('hue')}
      >
        {(hue, picked) => (
          <span
            className="mr-1.5 flex size-8 items-center justify-center rounded-full"
            style={{ background: `var(--bot-${hue})`, color: 'var(--bot-ink)' }}
          >
            {picked && <Check className="size-icon-md" aria-hidden="true" />}
          </span>
        )}
      </PickerRow>
      <PickerRow
        legend="Eyes"
        options={BOT_EYES}
        value={value.eyes}
        onPick={(eyes) => {
          onChange({ ...value, eyes });
        }}
        onReroll={reroll('eyes')}
      >
        {(eyes, picked) => (
          <Tile picked={picked}>
            <BotAvatar look={{ ...value, eyes }} mood="idle" size={34} />
          </Tile>
        )}
      </PickerRow>
      <PickerRow
        legend="On its head"
        options={[null, ...BOT_HEAD_EXTRAS]}
        value={value.head}
        onPick={(head) => {
          onChange({ ...value, head });
        }}
        onReroll={reroll('head')}
      >
        {(head, picked) => (
          <Tile picked={picked}>
            <BotAvatar look={{ ...value, head }} mood="idle" size={34} />
          </Tile>
        )}
      </PickerRow>
      <PickerRow
        legend="On its face"
        options={[null, ...BOT_FACE_EXTRAS]}
        value={value.face}
        onPick={(face) => {
          onChange({ ...value, face });
        }}
        onReroll={reroll('face')}
      >
        {(face, picked) => (
          <Tile picked={picked}>
            <BotAvatar look={{ ...value, face }} mood="idle" size={34} />
          </Tile>
        )}
      </PickerRow>
    </>
  );
}

function Tile({ picked, children }: { picked: boolean; children: ReactNode }) {
  return (
    <span
      className={cn(
        'flex size-12 items-end justify-center rounded-lg pb-1 transition-colors duration-150',
        picked ? 'bg-active' : 'group-hover:bg-elevated',
      )}
    >
      {children}
    </span>
  );
}

function PickerRow<T extends string | null>({
  legend,
  options,
  value,
  onPick,
  onReroll,
  children,
}: {
  legend: string;
  options: readonly T[];
  value: T;
  onPick: (option: T) => void;
  onReroll: () => void;
  children: (option: T, picked: boolean) => ReactNode;
}) {
  return (
    <div>
      <div className="flex items-center gap-1">
        <p className="text-label text-secondary">{legend}</p>
        <Button
          variant="ghost"
          size="sm"
          icon={RefreshCw}
          aria-label={`Another ${legend.toLowerCase()}`}
          onClick={onReroll}
        />
      </div>
      <Radios
        label={legend}
        options={options}
        value={value}
        onPick={onPick}
        className="mt-1 gap-1.5"
      >
        {children}
      </Radios>
    </div>
  );
}

/** Options side by side, each picked by seeing it. */
export function Radios<T extends string | null>({
  label,
  options,
  value,
  onPick,
  className,
  round = false,
  children,
}: {
  label: string;
  options: readonly T[];
  value: T;
  onPick: (option: T) => void;
  className: string;
  /** Each option is a circle. */
  round?: boolean;
  children: (option: T, picked: boolean) => ReactNode;
}) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const picked = Math.max(0, options.indexOf(value));

  // A radio group: the arrows move the choice and the focus together.
  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = (picked + step + options.length) % options.length;
    onPick(options[next]);
    buttons.current[next]?.focus();
  };

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={cn('flex flex-wrap', className)}
      onKeyDown={onKeyDown}
    >
      {options.map((option, index) => (
        <button
          key={option ?? 'none'}
          ref={(button) => {
            buttons.current[index] = button;
          }}
          type="button"
          role="radio"
          aria-checked={index === picked}
          aria-label={optionName(option)}
          title={optionName(option)}
          tabIndex={index === picked ? 0 : -1}
          onClick={() => {
            onPick(option);
          }}
          className={cn(
            'group focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus-ring',
            round ? 'rounded-full focus-visible:outline-offset-2' : 'rounded-lg',
          )}
        >
          {children(option, index === picked)}
        </button>
      ))}
    </div>
  );
}
