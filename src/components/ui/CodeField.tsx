import { motion } from 'framer-motion';
import { useEffect, useRef, useState } from 'react';
import { ClipboardPaste } from '@droidex/icons';
import { Button } from './Button';
import { Spinner } from './Spinner';
import { cn } from './cn';

const CODE_LENGTH = 6;
const SHAKE = { x: [0, -4, 4, -4, 4, 0] };

/**
 * A six-digit authenticator code shown as separate cells. One real input lies
 * over the cells, so typing, pasting and the phone's one-time-code autofill all
 * behave like a normal text field. It is drawn transparent rather than hidden:
 * iOS offers no Paste callout or code suggestion for an invisible field. A
 * Paste button reads the clipboard for anyone who copied the code elsewhere.
 */
export function CodeField({
  value,
  onChange,
  onComplete,
  onPasteProblem,
  busy,
  invalid,
}: {
  value: string;
  onChange: (value: string) => void;
  /** The sixth digit landed: the code is ready to check without another press. */
  onComplete: (code: string) => void;
  /** The clipboard held no code, or the browser kept it private; says what to do instead. */
  onPasteProblem: (message: string) => void;
  busy: boolean;
  /** The last code was refused: the cells shake once and the field takes focus back. */
  invalid: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  const activeIndex = Math.min(value.length, CODE_LENGTH - 1);

  useEffect(() => {
    if (invalid) inputRef.current?.focus();
  }, [invalid]);

  const enter = (text: string) => {
    const digits = text.replace(/\D/g, '').slice(0, CODE_LENGTH);
    onChange(digits);
    if (digits.length === CODE_LENGTH) onComplete(digits);
  };

  // Called from the tap itself: browsers read the clipboard only in a gesture.
  const paste = () => {
    navigator.clipboard.readText().then(
      (text) => {
        const digits = text.replace(/\D/g, '');
        if (digits.length !== CODE_LENGTH) {
          onPasteProblem('The clipboard has no 6-digit code.');
          return;
        }
        enter(digits);
      },
      () => {
        onPasteProblem('The clipboard is private here. Type the code, or press and hold to paste.');
      },
    );
  };

  return (
    <div className="flex items-center gap-2">
      <motion.div
        className="relative min-w-0 max-w-64 flex-1"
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
          autoFocus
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
            enter(event.target.value);
          }}
        />
        <div
          aria-hidden="true"
          className={cn(
            'pointer-events-none grid grid-cols-6 gap-2 transition-opacity duration-quick ease-out',
            busy && 'opacity-60',
          )}
        >
          {Array.from({ length: CODE_LENGTH }, (_, index) => {
            const digit = value[index] ?? '';
            const active = focused && !busy && index === activeIndex;
            const rest = invalid ? 'bg-danger-soft' : 'bg-field';
            return (
              <span
                key={index}
                className={cn(
                  'grid h-control-touch place-items-center rounded-md text-heading tabular-nums text-primary transition-colors duration-quick ease-out',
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
      {/* The spinner takes the Paste button's box, so the line never reflows. */}
      <span className="relative shrink-0">
        <Button
          variant="ghost"
          size="sm"
          icon={ClipboardPaste}
          disabled={busy}
          onClick={paste}
          className={cn('touch-target', busy && 'invisible')}
        >
          Paste
        </Button>
        {busy && (
          <span className="absolute inset-0 grid place-items-center text-muted">
            <Spinner className="size-icon-sm animate-spin" aria-label="Checking the code" />
          </span>
        )}
      </span>
    </div>
  );
}
