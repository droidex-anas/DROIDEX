import type { TranscriptEvent } from '@droidex/protocol';
import { lookupRecord } from '../../hooks/storeLookup';
import { useSessionLive } from '../../hooks/useSessionLive';
import { useStoreSelector } from '../../hooks/useStore';
import {
  AGENT_STATUS_LABEL,
  agentsOfSpawn,
  agentStatus,
  childSessionLabel,
  orderedChildSessions,
  pendingChildSession,
} from '../../lib/childSessions';
import { AgentAvatar } from '../AgentAvatar';
import { AgentElapsed } from '../agents/AgentElapsed';
import { agentTally } from '../agents/agentMonitorModel';
import { RowButton, RowLine } from './row';

// Enough of a workflow's agents to read as a group, and no more.
const AVATAR_LIMIT = 3;

/* The record of an agent the turn started: who it is and how it stands, and a
   way to read it. A workflow starts all of its agents in one call, so its line
   speaks for the group. The live view of running agents is the card above the
   composer. */
export function ChildSessionLine({
  event,
  onOpen,
}: {
  event: TranscriptEvent;
  // Null when the line stands for several agents.
  onOpen?: (childSessionId: string | null) => void;
}) {
  const reported = useStoreSelector(
    (state) =>
      agentsOfSpawn(
        event,
        Object.values(lookupRecord(state.childSessions, event.appSessionId) ?? {}),
      ),
    (left, right) =>
      left.length === right.length && left.every((agent, index) => agent === right[index]),
  );
  const turnLive = useSessionLive(event.appSessionId);
  const agents =
    reported.length > 0 ? orderedChildSessions(reported) : [pendingChildSession(event)];
  const first = agents[0];
  const alone = agents.length === 1;
  const statuses = agents.map((agent) => agentStatus(agent, turnLive));

  const line = (
    <>
      <span className="flex shrink-0 items-center gap-0.5">
        {agents.slice(0, AVATAR_LIMIT).map((agent) => (
          <AgentAvatar key={agent.childSessionId} seed={agent.childSessionId} size={16} />
        ))}
      </span>
      <LineName>
        {alone ? childSessionLabel(first, 0) : (first.group ?? `${String(agents.length)} agents`)}
      </LineName>
      <span className="shrink-0 tabular-nums text-muted">
        {alone ? (
          <>
            {AGENT_STATUS_LABEL[statuses[0]]} <AgentElapsed agent={first} />
          </>
        ) : (
          agentTally(statuses)
        )}
      </span>
    </>
  );
  if (!onOpen || reported.length === 0) return <RowLine>{line}</RowLine>;
  return (
    <RowButton
      onClick={() => {
        onOpen(alone ? first.childSessionId : null);
      }}
    >
      {line}
    </RowButton>
  );
}

function LineName({ children }: { children: string }) {
  return (
    <span
      title={children}
      className="min-w-0 truncate text-secondary transition-colors group-hover:text-primary"
    >
      {children}
    </span>
  );
}
