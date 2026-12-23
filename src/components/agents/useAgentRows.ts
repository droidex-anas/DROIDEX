import { useMemo } from 'react';
import { lookupRecord } from '../../hooks/storeLookup';
import { useSessionLive } from '../../hooks/useSessionLive';
import { useStoreSelector } from '../../hooks/useStore';
import { spawnedChildSessions } from '../../lib/childSessions';
import { childSpawnTranscriptEvents } from '../../lib/transcriptIngestion';
import { buildAgentRows, type AgentRow } from './agentMonitorModel';

/** A row for every agent a chat has started, from the moment it asked for one.
    It follows the spawns alone, so a chat streaming text never re-renders a list. */
export function useAgentRows(appSessionId: string | undefined): AgentRow[] {
  const id = appSessionId ?? '';
  const agents = useStoreSelector((state) => lookupRecord(state.childSessions, id));
  const spawns = useStoreSelector((state) => {
    const events = lookupRecord(state.transcripts, id);
    return events && childSpawnTranscriptEvents(events);
  });
  const models = useStoreSelector((state) => state.models);
  const provider = useStoreSelector((state) => lookupRecord(state.sessions, id)?.provider);
  const turnLive = useSessionLive(appSessionId ?? null);
  return useMemo(
    () =>
      buildAgentRows({
        agents: spawnedChildSessions(spawns ?? [], Object.values(agents ?? {})),
        models,
        provider,
        turnLive,
      }),
    [agents, spawns, models, provider, turnLive],
  );
}
