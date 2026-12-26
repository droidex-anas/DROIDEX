import type { SecretConnection } from '@droidex/protocol';
import { Approval } from '../Approval';
import { SecretApprovalAnswers } from './SecretApprovalAnswers';

/** The approval for using a saved key with one site, from any program an agent sets up. */
export function SecretConnectionCard({
  connection,
  agent,
}: {
  connection: Omit<SecretConnection, 'appSessionId'>;
  agent: string;
}) {
  const { requestId, name, host, warnings } = connection;
  return (
    <Approval
      asks={`${agent} wants to use ${name} with`}
      secret={host}
      why={`DROIDEX adds the key to each request itself. ${agent} doesn’t see it, and it isn’t written to any file.`}
    >
      {warnings.map((warning) => (
        <p key={warning} className="text-pretty text-body text-warning">
          {warning}
        </p>
      ))}
      <SecretApprovalAnswers
        requestId={requestId}
        agent={agent}
        allow={{
          label: `Allow with ${host}`,
          means: 'Agents and apps on this Mac can use it there until you turn it off in Settings.',
          lasting: true,
        }}
      />
    </Approval>
  );
}
