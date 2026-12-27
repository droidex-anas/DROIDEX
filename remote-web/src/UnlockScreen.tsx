import { useState } from 'react';
import { ClipboardPaste } from '@droidex/icons';
import { CODE_LENGTH, CodeField } from '../../src/components/ui/CodeField';
import { useViewportLayout } from '../../src/hooks/useViewportLayout';
import { GateButton, GateScreen } from './GateLayout';
import type { ConnectionStatus } from './remoteConnection';

/** Asks for a fresh authenticator code before this browser may request the laptop's approval. */
export function UnlockScreen({
  status,
  expired,
  authenticate,
}: {
  status: Extract<ConnectionStatus, { kind: 'code' }>;
  /** This browser was trusted before and its trust ran out. */
  expired: boolean;
  authenticate: (code: string) => Promise<void>;
}) {
  const { touch } = useViewportLayout();
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(status.feedback);
  const [pasteHint, setPasteHint] = useState('');
  // A rejected code comes back as a new code status, not as a failed authenticate().
  const [attempt, setAttempt] = useState(status);
  if (attempt !== status) {
    setAttempt(status);
    setSubmitting(false);
    setCode('');
    setError(status.feedback);
  }

  const unlock = (value: string) => {
    if (submitting) return;
    setSubmitting(true);
    setError('');
    authenticate(value).catch((reason: unknown) => {
      setSubmitting(false);
      setCode('');
      setError(reason instanceof Error ? reason.message : 'Unable to unlock. Try again.');
    });
  };
  const change = (value: string) => {
    setCode(value);
    setPasteHint('');
    if (error) setError('');
  };
  // Called from the tap itself: browsers read the clipboard only in a gesture.
  const paste = () => {
    navigator.clipboard.readText().then(
      (text) => {
        const digits = text.replace(/\D/g, '');
        if (digits.length !== CODE_LENGTH) {
          setPasteHint('There’s no 6-digit code on the clipboard.');
          return;
        }
        change(digits);
        unlock(digits);
      },
      () => {
        setPasteHint('Your browser kept the clipboard private. Type the code instead.');
      },
    );
  };

  let line = expired
    ? 'It’s been a while. Enter a fresh code from your authenticator app.'
    : 'Paste or type the 6 digits from your authenticator app.';
  if (submitting) line = 'Checking your code…';
  if (pasteHint) line = pasteHint;
  if (error) line = error;

  return (
    <GateScreen
      title={expired ? 'Welcome back' : 'Enter your code'}
      // A problem takes the instruction's place and its room, so nothing moves.
      line={
        <span
          role={error ? 'alert' : 'status'}
          className={`remote-code-line ${error ? 'text-danger' : ''}`}
        >
          {line}
        </span>
      }
    >
      <CodeField
        size="lg"
        value={code}
        onChange={change}
        onComplete={unlock}
        busy={submitting}
        invalid={error !== ''}
      />
      {touch && (
        <GateButton
          icon={ClipboardPaste}
          disabled={submitting}
          // Keeps the focus, and with it the keyboard, in the code.
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={paste}
        >
          Paste code
        </GateButton>
      )}
    </GateScreen>
  );
}
