import type { ChildSessionSummary } from '@droidex/protocol';
import { lookupRecord } from '../../hooks/storeLookup';
import { useStoreSelector } from '../../hooks/useStore';
import { agentStep } from '../../lib/agentStep';
import { latestTranscriptActivityForSource } from '../../lib/transcriptIngestion';

/** One agent's step. A row reads its own, so a streaming agent re-renders the
    line that changed and nothing around it. */
export function useAgentStep(agent: ChildSessionSummary): string {
  return useStoreSelector((state) => {
    const events = lookupRecord(state.transcripts, agent.parentAppSessionId);
    return agentStep(
      agent,
      events && latestTranscriptActivityForSource(events, agent.childSessionId),
    );
  });
}
