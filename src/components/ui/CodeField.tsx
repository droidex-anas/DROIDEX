import { motion } from 'framer-motion';
import { useEffect, useRef, useState } from 'react';
import { cn } from './cn';

export const CODE_LENGTH = 6;
const SHAKE = { x: [0, -4, 4, -4, 4, 0] };

/**
 * A six-digit authenticator code shown as separate cells. One real input lies
 * over the cells, so typing, pasting and the phone's one-time-code autofill all
 * behave like a normal text field. It is drawn transparent rather than hidden:
 * iOS offers no Paste callout or code suggestion for an invisible field.
 */
export function CodeField({
  value,
  onChange,
  onComplete,
  busy,
  invalid,
  size = 'md',
  keypad = false,
}: {
  value: string;
  onChange: (value: string) => void;
  /** The sixth digit landed: the code is ready to check without another press. */
  onComplete: (code: string) => void;
  busy: boolean;
  /** The last code was refused: the cells shake once and the field takes focus back. */
  invalid: boolean;
  /** `lg` is for a screen that asks for nothing else. */
  size?: 'md' | 'lg';
  /** The screen draws its own keypad, so the field waits for a tap instead of raising the keyboard. */
  keypad?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  const activeIndex = Math.min(value.length, CODE_LENGTH - 1);

  useEffect(() => {
    if (invalid && !keypad) inputRef.current?.focus();
  }, [invalid, keypad]);

  return (
    <motion.div
      className={cn('relative w-full', size === 'lg' ? 'max-w-xs' : 'max-w-64')}
      animate={invalid ? SHAKE : { x: 0 }}
      transition={{ duration: 0.24 }}
    >
      <input
        ref={inputRef}
        aria-label="Authenticator code"
        aria-invalid={invalid || undefined}
        value={value}
        // Read-only rather than disabled keeps focus, so a rejected code can be retyped at once.
        readOnly={busy}
        aria-busy={busy || undefined}
        autoFocus={!keypad}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9]*"
        // The cells draw the digits, caret and focus; the field only takes input.
        className="absolute inset-0 size-full cursor-text bg-transparent text-transparent caret-transparent selection:bg-transparent focus-visible:outline-none"
        onFocus={() => {
          setFocused(true);
        }}
        onBlur={() => {
          setFocused(false);
        }}
        onChange={(event) => {
          const digits = event.target.value.replace(/\D/g, '').slice(0, CODE_LENGTH);
          onChange(digits);
          if (digits.length === CODE_LENGTH) onComplete(digits);
        }}
      />
      <div
        aria-hidden="true"
        className={cn('pointer-events-none flex gap-2', busy && 'animate-pulse')}
      >
        {Array.from({ length: CODE_LENGTH }, (_, index) => {
          const digit = value[index] ?? '';
          const active = (focused || keypad) && !busy && index === activeIndex;
          const rest = invalid ? 'bg-danger-soft' : 'bg-field';
          return (
            <span
              key={index}
              className={cn(
                'grid min-w-0 flex-1 place-items-center rounded-md text-heading tabular-nums text-primary transition-colors duration-quick ease-out',
                size === 'lg' ? 'h-14' : 'h-control-touch',
                // Read as two threes, the way authenticator apps show a code.
                index === CODE_LENGTH / 2 && 'ml-2',
                active ? 'bg-active' : rest,
              )}
            >
              {digit}
              {active && !digit && (
                <span className="h-4 w-0.5 animate-pulse rounded-full bg-text motion-reduce:animate-none" />
              )}
            </span>
          );
        })}
      </div>
    </motion.div>
  );
}
