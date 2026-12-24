import { useCallback } from 'react';
import { useReducedMotion } from 'framer-motion';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import type { UtilityTab } from '../../lib/utilityPanel';
import { PaneTransition } from '../PaneTransition';
import { AgentPaneDetail } from './AgentPaneDetail';
import { AgentPaneList } from './AgentPaneList';
import type { AgentRow } from './agentMonitorModel';
import { useAgentRows } from './useAgentRows';
import { useAgentTranscript } from './useAgentTranscript';

/* The agents pane of the utility panel, one level deep: the chat's agents, and
   the agent the user picked. The open agent rides on the pane's tab, so it
   belongs to the chat and survives switching tools. An agent is read here and
   only here: its transcript never takes over the chat. */

export function AgentsWorkspace({
  tab,
  expanded,
  onToggleExpanded,
}: {
  tab: UtilityTab;
  expanded: boolean;
  onToggleExpanded: () => void;
}) {
  const dispatch = useStoreDispatch();
  const reduceMotion = useReducedMotion() === true;
  const { appSessionId, cwd } = useStoreSelector((state) => {
    const session = state.activeAppSessionId ? state.sessions[state.activeAppSessionId] : undefined;
    return { appSessionId: session?.appSessionId, cwd: session?.cwd };
  }, shallowEqual);
  const rows = useAgentRows(appSessionId);
  const open = rows.find((row) => row.child.childSessionId === tab.agentId);
  // Stable, so the list's rows can tell that nothing about them changed.
  const showAgent = useCallback(
    (agentId: string | null) => {
      dispatch({ type: 'UPDATE_UTILITY_TAB', tabId: tab.id, agentId });
    },
    [dispatch, tab.id],
  );

  if (rows.length === 0) {
    return (
      <div className="flex h-full items-center justify-center px-6 text-center text-body text-pretty text-muted">
        This chat has not started any agents.
      </div>
    );
  }

  return (
    <div data-testid="agents-workspace" className="flex h-full min-h-0 flex-col">
      <PaneTransition
        open={open !== undefined}
        reduceMotion={reduceMotion}
        viewKey={open?.child.childSessionId}
      >
        {open ? (
          <OpenAgent
            row={open}
            workspaceRoot={cwd}
            onShowAgent={showAgent}
            expanded={expanded}
            onToggleExpanded={onToggleExpanded}
          />
        ) : (
          <AgentPaneList
            rows={rows}
            onOpenAgent={showAgent}
            expanded={expanded}
            onToggleExpanded={onToggleExpanded}
          />
        )}
      </PaneTransition>
    </div>
  );
}

// Reads the transcript, which changes on every streamed token, so only an open
// agent does.
function OpenAgent({
  row,
  workspaceRoot,
  onShowAgent,
  expanded,
  onToggleExpanded,
}: {
  row: AgentRow;
  workspaceRoot: string | undefined;
  // Null goes back to the list.
  onShowAgent: (childSessionId: string | null) => void;
  expanded: boolean;
  onToggleExpanded: () => void;
}) {
  const conversation = useAgentTranscript(row.child);
  const toolActivity = useStoreSelector((state) => state.toolActivity);
  return (
    <AgentPaneDetail
      row={row}
      workspaceRoot={workspaceRoot}
      transcript={conversation.transcript}
      transcriptMutation={conversation.transcriptMutation}
      history={conversation.history}
      onRetryHistory={conversation.retry}
      onLoadEarlier={conversation.loadEarlier}
      toolActivity={toolActivity}
      onBack={() => {
        onShowAgent(null);
      }}
      onOpenNested={onShowAgent}
      expanded={expanded}
      onToggleExpanded={onToggleExpanded}
    />
  );
}
