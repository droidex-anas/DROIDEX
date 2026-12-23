import { useState } from 'react';
import { Lock, AlertTriangle } from '@droidex/icons';
import type { SecretRun } from '@droidex/protocol';
import { quoted, secretVault } from '../../lib/secrets';
import { Button } from '../ui/Button';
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
    <div className="px-4 pt-3.5 pb-3.5">
      <div className="flex items-start gap-2">
        <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-warning" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="text-body-strong text-primary">Run with {listed(names)}?</div>
          <div className="mt-0.5 text-body text-muted">
            {agent} wants to run this in{' '}
            <span className="break-all font-mono text-code-sm text-secondary">
              {quoted(run.cwd)}
            </span>
          </div>
        </div>
      </div>

      <div className="mt-3 rounded-lg bg-bg/50 px-3.5 py-2.5">
        <code className="font-mono text-code break-words whitespace-pre-wrap text-primary">
          {run.argv.map(quoted).join(' ')}
        </code>
        {run.resolvedPath !== run.argv[0] && (
          <div className="mt-1 font-mono text-code-sm break-all text-muted">
            {quoted(run.resolvedPath)}
          </div>
        )}
      </div>

      <ul className="mt-3 flex flex-col gap-2 text-caption text-muted">
        {run.stdin && (
          <li className="flex items-start gap-2">
            <Lock className="mt-0.5 size-icon-sm shrink-0" aria-hidden />
            {run.stdin} is piped into the command, not added to its environment.
          </li>
        )}
        {run.warnings.map((warning) => (
          <li key={warning} className="flex items-start gap-2 text-warning">
            <AlertTriangle className="mt-0.5 size-icon-sm shrink-0" aria-hidden />
            {warning}
          </li>
        ))}
        <li className="flex items-start gap-2">
          <Lock className="mt-0.5 size-icon-sm shrink-0" aria-hidden />
          The agent gets the output with each secret blanked out, as written or in common encodings.
          A program that disguises a secret some other way can still show it.
        </li>
      </ul>

      {error && (
        <p className="mt-3 text-caption text-danger" role="alert">
          {error}
        </p>
      )}

      {vault ? (
        <div className="mt-4 flex items-center justify-end gap-2">
          <Button
            variant="ghost"
            loading={busy === 'decline'}
            busy={busy !== null || answered}
            onClick={() => void settle('decline')}
          >
            Decline
          </Button>
          <Button
            variant="primary"
            loading={busy === 'run'}
            busy={busy !== null || answered}
            onClick={() => void settle('run')}
          >
            Run once
          </Button>
        </div>
      ) : (
        <p className="mt-3 text-caption text-muted">Approve this in DROIDEX on your Mac.</p>
      )}
    </div>
  );
}
