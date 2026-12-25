import { useState, type ReactNode, type SyntheticEvent } from 'react';
import { cn } from '../../src/components/ui/cn';
import { CodeField } from '../../src/components/ui/CodeField';
import { GateButton, GateScreen } from './GateLayout';
import type { ConnectionStatus } from './remoteConnection';

/** Asks for a fresh authenticator code before this browser may request the laptop's approval. */
export function UnlockScreen({
  status,
  expired,
  authenticate,
  children,
}: {
  status: Extract<ConnectionStatus, { kind: 'code' }>;
  /** This browser was trusted before and its trust ran out. */
  expired: boolean;
  authenticate: (code: string) => Promise<void>;
  /** Shown under the form, such as a way to forget this browser. */
  children?: ReactNode;
}) {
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

  return (
    <GateScreen
      title={expired ? 'Welcome back' : 'Unlock this browser'}
      line={
        expired
          ? 'This browser’s trust ran out. Enter the current code from your authenticator to ask your laptop again.'
          : 'Enter the current 6-digit code from your authenticator app.'
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event: SyntheticEvent<HTMLFormElement>) => {
          event.preventDefault();
          if (code.length === 6) unlock(code);
        }}
      >
        <CodeField
          value={code}
          onChange={(value) => {
            setCode(value);
            setPasteHint('');
            if (error) setError('');
          }}
          onComplete={unlock}
          onPasteProblem={setPasteHint}
          busy={submitting}
          invalid={error !== ''}
        />
        {/* One line whatever it says, so a refused code moves nothing. */}
        <p
          role={error ? 'alert' : 'status'}
          className={cn('min-h-5 text-body', error ? 'text-danger' : 'text-muted')}
        >
          {error || pasteHint || 'Next, allow this browser on your laptop.'}
        </p>
        <GateButton
          type="submit"
          variant="primary"
          loading={submitting}
          disabled={submitting || code.length !== 6}
        >
          Unlock
        </GateButton>
      </form>
      {children}
    </GateScreen>
  );
}
