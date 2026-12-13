import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import { shallowEqual, useStoreSelector, type AppState } from '../../hooks/useStore';
import { sessionIsLive } from '../../lib/sessions';
import { isWorkingAgent } from '../../lib/childSessions';
import { currentAgentRun } from '../agents/agentMonitorModel';
import { useOpenAgent } from '../agents/useOpenAgent';
import { AgentDockLine } from './AgentDockLine';

/* What sits between the transcript and the composer: the agent monitor's
   collapsed line, while a wave is in flight. */

export default function ComposerDock({ appSessionId }: { appSessionId: string | null }) {
  const [expanded, setExpanded] = useState(false);
  const agents = useDockedAgents(appSessionId);
  const openAgent = useOpenAgent();
  // Between two waves of one turn the line leaves and returns. It must come back
  // the way a new line arrives, collapsed, rather than wearing the expansion the
  // previous wave was given.
  const docked = agents !== null;
  useEffect(() => {
    if (!docked) setExpanded(false);
  }, [docked]);

  return (
    <AnimatePresence initial={false}>
      {agents && (
        <AgentDockLine
          key="agents"
          sessions={agents.sessions}
          models={agents.models}
          expanded={expanded}
          onExpandedChange={setExpanded}
          onOpen={(child) => {
            openAgent(child.childSessionId);
          }}
          {...(agents.provider !== undefined ? { provider: agents.provider } : {})}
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

function useDockedAgents(appSessionId: string | null) {
  const source = useStoreSelector((state) => selectDockedAgents(state, appSessionId), shallowEqual);

  return useMemo(() => {
    if (!source.children || source.missionControl) return null;
    const sessions = currentAgentRun(Object.values(source.children));
    // Above the composer is how the user knows agents are working right now, so
    // the line follows the agents alone and never the chat's own turn: it docks
    // while the newest wave still has one working and leaves when none does. A
    // finished wave stays in the Subagents panel and the transcript.
    if (!sessions.some((child) => isWorkingAgent(child, source.live))) return null;
    return {
      sessions,
      models: source.models,
      ...(source.provider !== undefined ? { provider: source.provider } : {}),
    };
  }, [source.children, source.live, source.missionControl, source.models, source.provider]);
}
