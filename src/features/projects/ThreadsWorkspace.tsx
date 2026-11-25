import { useState } from 'react';
import { useReducedMotion } from 'framer-motion';
import { toast } from '../../lib/toast';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import type { UtilityTab } from '../../lib/utilityPanel';
import type { TranscriptEvent, ProjectStep } from '@droidex/protocol';
import { resumeProject } from './client';
import { PaneTransition } from './PaneTransition';
import { ThreadDetail } from './ThreadDetail';
import { ThreadList, type ThreadListView } from './ThreadList';
import type { ThreadRow } from './threadBoard';

import { entryForSession, useProjectBoard } from './useProjectBoard';
import { useRelativeTimeNow } from '../../hooks/useRelativeTimeNow';

/* The Threads tab of the utility panel: every thread this chat runs, grouped by
   what it needs, and the one thread the user opened. One level deep, like the
   Subagents tab: a thread never takes over the tab strip.

   Threads are top-level conversations, so the panel reads the same session
   signals the sidebar does and leaves the chat itself in the main pane. */

export function ThreadsWorkspace({ tab }: { tab: UtilityTab }) {
  const dispatch = useStoreDispatch();
  const reduceMotion = useReducedMotion() === true;
  const { entries } = useProjectBoard();
  const now = useRelativeTimeNow();
  const [view, setView] = useState<ThreadListView>('threads');
  const { threadId } = tab;
  const state = useStoreSelector((current) => {
    const session = current.activeAppSessionId
      ? current.sessions[current.activeAppSessionId]
      : undefined;
    const transcripts: Partial<Record<string, TranscriptEvent[]>> = current.transcripts;
    // Only the open thread's entries: the whole maps change on every token of any chat.
    return {
      session,
      transcript: threadId ? transcripts[threadId] : undefined,
      historyError: threadId ? (current.sessionRestore[threadId]?.error ?? '') : '',
      toolActivity: current.toolActivity,
    };
  }, shallowEqual);
  const { session } = state;
  const entry = entryForSession(entries, session?.appSessionId);
  const project = entry?.project;
  const rows = entry?.rows ?? EMPTY_ROWS;

  const open = rows.find((row) => row.appSessionId === threadId);
  const showThread = (id: string | null) => {
    dispatch({ type: 'UPDATE_UTILITY_TAB', tabId: tab.id, threadId: id });
  };
  /* A thread opens as its own chat, where it takes a tab in the project's
     header and brings this panel with it. A queued one has no chat yet, so it
     is read here. */
  const openThread = (id: string) => {
    if (rows.find((row) => row.appSessionId === id)?.status === 'queued') {
      showThread(id);
      return;
    }
    dispatch({ type: 'SET_ACTIVE_SESSION', id });
    dispatch({ type: 'OPEN_UTILITY_TOOL', tool: 'threads', appSessionId: id });
  };

  return (
    <div data-testid="threads-workspace" className="flex h-full min-h-0 flex-col">
      <PaneTransition open={Boolean(open)} reduceMotion={reduceMotion} viewKey={open?.appSessionId}>
        {open ? (
          <ThreadDetail
            row={open}
            transcript={state.transcript}
            historyError={state.historyError}
            toolActivity={state.toolActivity}
            onBack={() => {
              showThread(null);
            }}
            onOpenInChat={() => {
              dispatch({ type: 'SET_ACTIVE_SESSION', id: open.appSessionId });
            }}
          />
        ) : (
          <ThreadList
            rows={rows}
            plan={project?.plan ?? EMPTY_PLAN}
            title={project?.title}
            cwd={session?.cwd}
            startedAt={project?.startedAt}
            done={project?.done}
            held={project?.paused === true}
            uncertain={project?.uncertain ?? 0}
            leadStopped={project?.leadStopped === true}
            {...(project
              ? {
                  onResume: () => {
                    resumeProject(project.id).catch((error: unknown) => {
                      toast.error(error instanceof Error ? error.message : String(error));
                    });
                  },
                }
              : {})}
            now={now}
            error={project?.error ?? ''}
            activeAppSessionId={session?.appSessionId}
            view={view}
            onViewChange={setView}
            onOpenThread={openThread}
          />
        )}
      </PaneTransition>
    </div>
  );
}

const EMPTY_PLAN: ProjectStep[] = [];
const EMPTY_ROWS: ThreadRow[] = [];
