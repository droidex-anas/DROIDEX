import type { ButtonHTMLAttributes, KeyboardEvent, ReactNode } from 'react';
import { Check } from '@droidex/icons';
import { cn } from './cn';

/* The answers to a question an agent asks, wherever it is asked: lettered
   rows that A, B, C pick, then the person's own words last. Answered, the
   transcript folds it to one quiet line (`QuestionLine`). */

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** A choice's key, as the row shows it. */
export function ChoiceLetter({ index, picked = false }: { index: number; picked?: boolean }) {
  return (
    <kbd
      className={cn(
        'flex size-5 shrink-0 items-center justify-center rounded-md font-sans text-caption font-medium transition-colors duration-150',
        picked
          ? 'bg-active text-primary'
          : 'bg-elevated text-secondary group-hover:bg-active group-focus-visible:bg-active',
      )}
    >
      {LETTERS[index]}
    </kbd>
  );
}

/** One lettered answer. `picked` marks it chosen where several can be held. */
export function ChoiceRow({
  index,
  label,
  description,
  picked,
  className,
  ...button
}: {
  index: number;
  label: ReactNode;
  description?: ReactNode;
  picked?: boolean;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>) {
  return (
    <button
      type="button"
      data-choice
      aria-pressed={picked}
      className={cn(
        'group flex w-full min-w-0 items-start gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors duration-150 hover:bg-raised-hover focus-visible:bg-raised-hover focus-visible:outline-none active:bg-active aria-pressed:bg-active aria-disabled:opacity-50 aria-disabled:hover:bg-transparent',
        className,
      )}
      {...button}
    >
      <ChoiceLetter index={index} picked={picked} />
      <span className="min-w-0 flex-1 pt-px">
        <span className="block break-words text-body text-primary">{label}</span>
        {description && (
          <span className="mt-0.5 block break-words text-body text-muted">{description}</span>
        )}
      </span>
      {/* Laid out always, so picking never shifts the label. */}
      {picked !== undefined && (
        <Check
          aria-hidden="true"
          className={cn('mt-0.5 size-icon-sm shrink-0 text-primary', !picked && 'invisible')}
        />
      )}
    </button>
  );
}

/**
 * Letters pick the lettered choices and arrows also reach the custom answer.
 * Returns whether the key was taken.
 */
export function handleChoiceKeys(event: KeyboardEvent<HTMLElement>): boolean {
  const target = event.target;
  if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return false;
  const inField = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    if (inField && (!target.hasAttribute('data-choice-custom') || target.value)) return false;
    const rows = [
      ...event.currentTarget.querySelectorAll<HTMLElement>('[data-choice], [data-choice-custom]'),
    ];
    const at = rows.findIndex((row) => row === target);
    const down = event.key === 'ArrowDown';
    const step = down ? 1 : rows.length - 1;
    const next = at < 0 ? rows.at(down ? 0 : -1) : rows.at((at + step) % rows.length);
    if (!next) return false;
    event.preventDefault();
    next.focus();
    return true;
  }
  if (inField) return false;
  const index = event.key.length === 1 ? LETTERS.indexOf(event.key.toUpperCase()) : -1;
  const row =
    index < 0
      ? undefined
      : event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-choice]')[index];
  if (!row) return false;
  event.preventDefault();
  row.click();
  return true;
}
