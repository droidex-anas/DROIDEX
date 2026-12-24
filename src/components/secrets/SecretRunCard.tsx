import { useState } from 'react';
import { AlertTriangle } from '@droidex/icons';
import type { SecretRun } from '@droidex/protocol';
import { quoted, secretVault } from '../../lib/secrets';
import { Approval, ApprovalAnswers, CommandBlock } from '../Approval';
import { useVaultAction } from './useVaultAction';

function listed(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The approval for one command that uses saved secrets. It shows the program
 * that will really run (resolved through PATH), every argument, and where;
 * nothing about it can be remembered or approved by anyone but this window.
 */
export function SecretRunCard({
  run,
  agent,
}: {
  run: Omit<SecretRun, 'appSessionId'>;
  agent: string;
}) {
  const vault = secretVault();
  const { busy, error, run: act } = useVaultAction<'run' | 'decline'>();
  const names = [
    ...run.secrets,
    ...(run.stdin && !run.secrets.includes(run.stdin) ? [run.stdin] : []),
  ];

  // Answered: the card waits for the sidecar to retire it, with nothing left to press.
  const [answered, setAnswered] = useState(false);
  const settle = async (action: 'run' | 'decline') => {
    const done = await act(action, () =>
      action === 'run'
        ? vault?.approveRun({ requestId: run.requestId })
        : vault?.decline({ requestId: run.requestId }),
    );
    if (done) setAnswered(true);
  };

  return (
    <Approval
      asks={`${agent} wants to run a command with ${listed(names)}`}
      why={
        <>
          In <Path>{run.cwd}</Path>
          {run.resolvedPath !== run.argv[0] && (
            <>
              , using <Path>{run.resolvedPath}</Path>
            </>
          )}
          {run.stdin && `. ${run.stdin} is piped into the command, not added to its environment`}.
        </>
      }
    >
      <CommandBlock label="Command">{run.argv.map(quoted).join(' ')}</CommandBlock>
      {run.warnings.map((warning) => (
        <p key={warning} className="flex items-start gap-2 text-body text-warning">
          <AlertTriangle className="mt-px size-icon-md shrink-0" aria-hidden />
          {warning}
        </p>
      ))}
      <p className="text-pretty text-body text-muted">
        {agent} sees the output with each secret blanked out, as written or in common encodings. A
        program that disguises a secret some other way can still show it.
      </p>

      {error && (
        <p className="text-body text-danger" role="alert">
          {error}
        </p>
      )}

      {vault ? (
        <ApprovalAnswers
          busy={busy !== null || answered}
          answers={[
            {
              label: 'Allow once',
              means: 'Only this request.',
              onPick: () => void settle('run'),
            },
            {
              label: 'Deny',
              means: `${agent} won't do this.`,
              onPick: () => void settle('decline'),
            },
          ]}
        />
      ) : (
        <p className="pb-1.5 text-body text-secondary">Answer this in DROIDEX on your Mac.</p>
      )}
    </Approval>
  );
}

function Path({ children }: { children: string }) {
  return <span className="break-all text-secondary">{quoted(children)}</span>;
}
