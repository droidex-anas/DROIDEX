import type { SecretRun } from '@droidex/protocol';
import { listed, quoted } from '../../lib/secrets';
import { Approval, CommandBlock } from '../Approval';
import { SecretApprovalAnswers } from './SecretApprovalAnswers';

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
  const names = [
    ...run.secrets,
    ...(run.stdin && !run.secrets.includes(run.stdin) ? [run.stdin] : []),
  ];

  return (
    <Approval
      asks={`${agent} wants to run a command with`}
      secret={listed(names)}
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
        <p key={warning} className="text-pretty text-body text-warning">
          {warning}
        </p>
      ))}
      <p className="text-pretty text-body text-muted">
        {agent} sees the output with each secret blanked out, as written or in common encodings. A
        program that disguises a secret some other way can still show it.
      </p>

      <SecretApprovalAnswers requestId={run.requestId} agent={agent} />
    </Approval>
  );
}

function Path({ children }: { children: string }) {
  return <span className="break-all text-secondary">{quoted(children)}</span>;
}
