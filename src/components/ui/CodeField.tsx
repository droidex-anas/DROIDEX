import { motion } from 'framer-motion';
import { useEffect, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { cn } from './cn';

export const CODE_LENGTH = 6;
const WIDTH = { md: 'max-w-64', lg: 'max-w-xs' };
const SHAKE = { x: [0, -4, 4, -4, 4, 0] };

/** What a code is made of, and how it is typed. */
export interface CodeFormat {
  label: string;
  length: number;
  /** Leaves only what the code can hold of what was typed or pasted. */
  clean: (typed: string) => string;
  input: Pick<
    InputHTMLAttributes<HTMLInputElement>,
    'inputMode' | 'autoComplete' | 'autoCapitalize' | 'pattern' | 'spellCheck'
  >;
}
const AUTHENTICATOR: CodeFormat = {
  label: 'Authenticator code',
  length: CODE_LENGTH,
  clean: (typed) => typed.replace(/\D/g, ''),
  input: { inputMode: 'numeric', autoComplete: 'one-time-code', pattern: '[0-9]*' },
};

/** One character of a code, in two halves, the way people read a code out. */
export function CodeCell({
  isSecondHalf,
  className,
  children,
}: {
  isSecondHalf: boolean;
  className: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cn(
        'grid min-w-0 flex-1 place-items-center rounded-md tabular-nums text-primary',
        isSecondHalf && 'ml-2',
        className,
      )}
    >
      {children}
    </span>
  );
}

/**
 * A code shown as separate cells, a six-digit authenticator code unless `format`
 * says otherwise. One real input lies over the cells, so typing, pasting and the
 * phone's one-time-code autofill all behave like a normal text field. It is drawn
 * transparent rather than hidden: iOS offers no Paste callout or code suggestion
 * for an invisible field.
 */
export function CodeField({
  format = AUTHENTICATOR,
  value,
  onChange,
  onComplete,
  busy,
  invalid,
  size = 'md',
}: {
  format?: CodeFormat;
  value: string;
  onChange: (value: string) => void;
  /** The last character landed: the code is ready to check without another press. */
  onComplete: (code: string) => void;
  busy: boolean;
  /** The last code was refused: the cells shake once and the field takes focus back. */
  invalid: boolean;
  /** `lg` is for a screen that asks for nothing else. */
  size?: 'md' | 'lg';
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  const activeIndex = Math.min(value.length, format.length - 1);

  useEffect(() => {
    if (invalid) inputRef.current?.focus();
  }, [invalid]);

  return (
    <motion.div
      className={cn('relative w-full', format.length > CODE_LENGTH ? 'max-w-sm' : WIDTH[size])}
      animate={invalid ? SHAKE : { x: 0 }}
      transition={{ duration: 0.24 }}
    >
      <input
        ref={inputRef}
        aria-label={format.label}
        aria-invalid={invalid || undefined}
        value={value}
        // Read-only rather than disabled keeps focus, so a rejected code can be retyped at once.
        readOnly={busy}
        aria-busy={busy || undefined}
        autoFocus
        {...format.input}
        // The cells draw the digits, caret and focus; the field only takes input.
        className="absolute inset-0 size-full cursor-text bg-transparent text-transparent caret-transparent selection:bg-transparent focus-visible:outline-none"
        onFocus={() => {
          setFocused(true);
        }}
        onBlur={() => {
          setFocused(false);
        }}
        onChange={(event) => {
          const code = format.clean(event.target.value).slice(0, format.length);
          onChange(code);
          if (code.length === format.length) onComplete(code);
        }}
      />
      <div
        aria-hidden="true"
        className={cn('pointer-events-none flex gap-2', busy && 'animate-pulse')}
      >
        {Array.from({ length: format.length }, (_, index) => {
          const character = value[index] ?? '';
          const active = focused && !busy && index === activeIndex;
          const rest = invalid ? 'bg-danger-soft' : 'bg-field';
          return (
            <CodeCell
              key={index}
              isSecondHalf={index === format.length / 2}
              className={cn(
                'text-heading transition-colors duration-quick ease-out',
                size === 'lg' ? 'h-14' : 'h-control-touch',
                active ? 'bg-active' : rest,
              )}
            >
              {character}
              {active && !character && (
                <span className="h-4 w-0.5 animate-pulse rounded-full bg-text motion-reduce:animate-none" />
              )}
            </CodeCell>
          );
        })}
      </div>
    </motion.div>
  );
}
