import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { shallowEqual, useStoreSelector, type AppState } from '../../hooks/useStore';
import { sessionIsLive } from '../../lib/sessions';
import { buildAgentRows, dockedAgents, type AgentRow } from '../agents/agentMonitorModel';
import { useOpenAgent } from '../agents/useOpenAgent';
import { AgentDockLine } from './AgentDockLine';

/* What sits between the transcript and the composer: the agent monitor's
   collapsed line, while a wave is in flight. */

export default function ComposerDock({ appSessionId }: { appSessionId: string | null }) {
  const [expanded, setExpanded] = useState(false);
  const rows = useDockedRows(appSessionId);
  const openAgent = useOpenAgent();
  // Between two waves of one turn the line leaves and returns. It must come back
  // the way a new line arrives, collapsed, rather than wearing the expansion the
  // previous wave was given.
  const docked = rows.length > 0;
  useEffect(() => {
    if (!docked) setExpanded(false);
  }, [docked]);

  return (
    <AnimatePresence initial={false}>
      {docked && (
        <AgentDockLine
          key="agents"
          rows={rows}
          expanded={expanded}
          onExpandedChange={setExpanded}
          onOpen={openAgent}
        />
      )}
    </AnimatePresence>
  );
}

/** The docked line is derived from the session's registered children alone: the
    composer re-renders on every streamed token, and reading the transcript here
    would put a scan of it on that path. Exported so that contract stays
    checkable: appending a transcript event must leave this shallow-equal. */
export function selectDockedAgents(state: AppState, appSessionId: string | null) {
  const session = appSessionId ? state.sessions[appSessionId] : null;
  // Keyed renderer maps are typed as always-present; Partial keeps the lookup
  // honest without changing runtime behavior.
  const childrenByParent: Partial<typeof state.childSessions> = state.childSessions;
  return {
    children: session ? childrenByParent[session.appSessionId] : undefined,
    live: session ? sessionIsLive(session) : false,
    models: state.models,
    provider: session?.provider,
    missionControl: session?.sessionPurpose === 'mission-control',
  };
}

// Above the composer is how the user knows agents are working right now, so the
// card follows the agents alone and never the chat's own turn: it docks while any
// of them works and leaves when none does. What finished stays in the Subagents
// panel and the transcript.
function useDockedRows(appSessionId: string | null): readonly AgentRow[] {
  const { children, live, missionControl, models, provider } = useStoreSelector(
    (state) => selectDockedAgents(state, appSessionId),
    shallowEqual,
  );
  return useMemo(() => {
    if (!children || missionControl) return [];
    const agents = dockedAgents(Object.values(children), live);
    return buildAgentRows({ agents, models, provider, turnLive: live });
  }, [children, live, missionControl, models, provider]);
}
