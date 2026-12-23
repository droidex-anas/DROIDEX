import type { ChildSessionSummary } from '@droidex/protocol';
import { useSecondClock } from '../../hooks/useSecondClock';
import { formatDuration } from '../../lib/tools';
import { agentElapsedMs } from './agentMonitorModel';

/** How long an agent has worked, or did. Its own component, so a tick redraws
    the number and not the row around it. */
export function AgentElapsed({ agent }: { agent: ChildSessionSummary }) {
  const now = useSecondClock(agent.status === 'running' && !agent.queued);
  const elapsed = agentElapsedMs(agent, now);
  return elapsed === undefined ? null : formatDuration(elapsed);
}
