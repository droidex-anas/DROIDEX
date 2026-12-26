import { Backspace, ClipboardPaste } from '@droidex/icons';
import { CODE_LENGTH } from '../../src/components/ui/CodeField';

const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

const KEY =
  'grid h-full place-items-center rounded-lg text-primary transition-colors duration-quick ease-out active:bg-active disabled:opacity-40';
const DIGIT_KEY = `${KEY} bg-elevated text-headline tabular-nums`;

/**
 * Digits within a thumb's reach, for touch screens. The phone's own keyboard
 * covers half the screen and pushes the page around; it still opens from the
 * cells for anyone who wants its code suggestion.
 */
export function CodeKeypad({
  value,
  busy,
  onChange,
  onPasteProblem,
}: {
  value: string;
  busy: boolean;
  onChange: (value: string) => void;
  /** The clipboard held no code, or the browser kept it private; says what to do instead. */
  onPasteProblem: (message: string) => void;
}) {
  // Called from the tap itself: browsers read the clipboard only in a gesture.
  const paste = () => {
    navigator.clipboard.readText().then(
      (text) => {
        const digits = text.replace(/\D/g, '');
        if (digits.length === CODE_LENGTH) onChange(digits);
        else onPasteProblem('There’s no 6-digit code on the clipboard.');
      },
      () => {
        onPasteProblem('Your browser kept the clipboard private. Type the code instead.');
      },
    );
  };
  const digit = (key: string) => (
    <button
      key={key}
      type="button"
      disabled={busy}
      className={DIGIT_KEY}
      onClick={() => {
        if (value.length < CODE_LENGTH) onChange(value + key);
      }}
    >
      {key}
    </button>
  );

  return (
    <div className="remote-keypad" role="group" aria-label="Keypad">
      {DIGITS.map(digit)}
      <button
        type="button"
        disabled={busy}
        aria-label="Paste the code"
        className={KEY}
        onClick={paste}
      >
        <ClipboardPaste className="size-6 text-secondary" aria-hidden="true" />
      </button>
      {digit('0')}
      <button
        type="button"
        disabled={busy || value === ''}
        aria-label="Delete the last digit"
        className={KEY}
        onClick={() => {
          onChange(value.slice(0, -1));
        }}
      >
        <Backspace className="size-6 text-secondary" aria-hidden="true" />
      </button>
    </div>
  );
}
