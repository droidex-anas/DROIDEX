import type { ButtonHTMLAttributes, KeyboardEvent, ReactNode } from 'react';
import { cn } from './cn';
import { Menu } from './Menu';
import { Picker } from './Picker';

/* The answers to anything an agent asks, wherever it is asked: a question, an
   approval, a secret. They are the access picker's rows, words alone, and as
   there only an answer that gives something lasting takes a colour. Answered,
   the transcript folds a question to one quiet line (`QuestionLine`). */

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** One answer: its words, and under them what picking it does. */
export function ChoiceRow({
  label,
  description,
  picked,
  lasting = false,
  sending = false,
  className,
  ...button
}: {
  label: ReactNode;
  description?: ReactNode;
  /** Held until it is sent, for an answer that can still change. */
  picked?: boolean;
  /** Picking it stops the agent asking again. */
  lasting?: boolean;
  /** The answer is on its way. */
  sending?: boolean;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>) {
  return (
    <Picker.Action
      data-choice
      checked={picked}
      className={cn(
        'focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus-ring aria-pressed:before:bg-raised-pressed',
        className,
      )}
      {...button}
    >
      <span className="min-w-0 flex-1 break-words">
        <span className={cn('block', lasting && 'text-warning')}>{label}</span>
        {description && <Menu.Description className="text-pretty">{description}</Menu.Description>}
      </span>
      {sending && <Menu.Meta>Sending…</Menu.Meta>}
    </Picker.Action>
  );
}

// A or 1 is the first choice, B or 2 the second.
function placeOf(key: string): number {
  if (/^[1-9]$/.test(key)) return Number(key) - 1;
  return key.length === 1 ? LETTERS.indexOf(key.toUpperCase()) : -1;
}

/**
 * Letters and numbers pick a choice by its place, and arrows also reach the custom answer.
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
  const index = placeOf(event.key);
  const row =
    index < 0
      ? undefined
      : event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-choice]')[index];
  if (!row) return false;
  event.preventDefault();
  row.click();
  return true;
}
