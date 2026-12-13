import { motion } from 'framer-motion';
import { useState } from 'react';
import { ClipboardPaste } from '@droidex/icons';
import { Button } from '../../src/components/ui/Button';
import { cn } from '../../src/components/ui/cn';

const CODE_LENGTH = 6;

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
  busy,
  invalid,
}: {
  value: string;
  onChange: (value: string) => void;
  onComplete: (code: string) => void;
  busy: boolean;
  invalid: boolean;
}) {
  const [focused, setFocused] = useState(false);
  const [pasteHint, setPasteHint] = useState('');
  const activeIndex = Math.min(value.length, CODE_LENGTH - 1);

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
          setPasteHint('The clipboard has no 6-digit code.');
          return;
        }
        setPasteHint('');
        enter(digits);
      },
      () => {
        setPasteHint('This browser kept the clipboard private. Press and hold the code to paste.');
      },
    );
  };

  return (
    <div className="flex flex-col gap-2">
      <motion.div
        className="relative"
        animate={invalid ? { x: [0, -6, 6, -3, 3, 0] } : { x: 0 }}
        transition={{ duration: 0.32 }}
      >
        <input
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
            setPasteHint('');
            enter(event.target.value);
          }}
        />
        <div aria-hidden="true" className="pointer-events-none grid grid-cols-6 gap-2">
          {Array.from({ length: CODE_LENGTH }, (_, index) => {
            const digit = value[index] ?? '';
            const active = focused && !busy && index === activeIndex;
            return (
              <span
                key={index}
                className={cn(
                  'grid h-14 place-items-center rounded-lg font-mono text-title tabular-nums text-primary transition duration-150 ease-out',
                  active ? 'bg-active ring-1.5 ring-focus-ring' : 'bg-field',
                  invalid && !active && 'bg-danger-soft',
                  busy && 'opacity-60',
                )}
              >
                {digit}
                {active && !digit && (
                  <span className="h-6 w-0.5 rounded-full bg-text animate-pulse motion-reduce:animate-none" />
                )}
              </span>
            );
          })}
        </div>
      </motion.div>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          icon={ClipboardPaste}
          disabled={busy}
          onClick={paste}
          className="touch-target -ml-2.5"
        >
          Paste code
        </Button>
        {pasteHint && (
          <p role="status" className="min-w-0 text-caption text-muted">
            {pasteHint}
          </p>
        )}
      </div>
    </div>
  );
}
