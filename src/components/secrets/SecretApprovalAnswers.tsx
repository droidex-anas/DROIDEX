import { useState } from 'react';
import { secretVault } from '../../lib/secrets';
import { ApprovalAnswers } from '../Approval';
import { useVaultAction } from './useVaultAction';

const ALLOW_ONCE = { label: 'Allow once', means: 'Only this request.', lasting: false };

/** Allow or Deny, for a use of saved secrets. Only this window can answer. */
export function SecretApprovalAnswers({
  requestId,
  agent,
  allow = ALLOW_ONCE,
}: {
  requestId: string;
  agent: string;
  allow?: typeof ALLOW_ONCE;
}) {
  const vault = secretVault();
  const { busy, error, run } = useVaultAction();
  // Answered: the card waits for the sidecar to retire it, with nothing left to press.
  const [answered, setAnswered] = useState(false);
  if (!vault) return <AnswerOnMac />;

  const settle = async (answer: 'approve' | 'decline') => {
    if (await run('save', () => vault[answer]({ requestId }))) setAnswered(true);
  };

  return (
    <>
      {error && (
        <p className="text-body text-danger" role="alert">
          {error}
        </p>
      )}
      <ApprovalAnswers
        busy={busy !== null || answered}
        answers={[
          {
            ...allow,
            onPick: () => void settle('approve'),
          },
          {
            label: 'Deny',
            means: `${agent} won't do this.`,
            onPick: () => void settle('decline'),
          },
        ]}
      />
    </>
  );
}

export function AnswerOnMac() {
  return <p className="pb-1.5 text-body text-secondary">Answer this in DROIDEX on your Mac.</p>;
}
