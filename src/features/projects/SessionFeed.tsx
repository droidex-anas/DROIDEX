import { useLayoutEffect, type ReactNode } from 'react';
import type { SessionSummary, TranscriptEvent } from '@droidex/protocol';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { useSessionHistory } from '../../hooks/useSessionHistory';
import { useFollowLatest } from '../../hooks/useFollowLatest';
import { loadSessionHistory } from '../../lib/commands';
import { sessionIsLive } from '../../lib/sessions';
import { primaryStreamingTextEvent } from '../../lib/transcriptMutation';
import { MessageFeed } from '../../components/MessageFeed';
import TurnSteps from '../../components/transcript/TurnSteps';
import { Button } from '../../components/ui/Button';

const EMPTY_TRANSCRIPT: TranscriptEvent[] = [];
const HISTORY_PAGE_EVENTS = 240;

/* A Project chat's conversation: the lead's in the main pane, a worker's in
   the panel. Whoever shows it owns what sits below. */
export function SessionFeed({
  session,
  className,
  empty,
}: {
  session: SessionSummary;
  /** The column the conversation reads in. */
  className: string;
  /** Shown before the chat has said anything. */
  empty: ReactNode;
}) {
  const { appSessionId } = session;
  // Owned here, so the scroll is followed from the moment the chat appears.
  const follow = useFollowLatest();
  const dispatch = useStoreDispatch();
  // On screen, so its history is not released as an inactive chat's.
  useLayoutEffect(() => {
    dispatch({ type: 'PROJECT_FEED_SHOWN', appSessionId, shown: true });
    return () => {
      dispatch({ type: 'PROJECT_FEED_SHOWN', appSessionId, shown: false });
    };
  }, [appSessionId, dispatch]);
  useSessionHistory(appSessionId);
  const state = useStoreSelector(
    (current) => ({
      transcript: Object.hasOwn(current.transcripts, appSessionId)
        ? current.transcripts[appSessionId]
        : EMPTY_TRANSCRIPT,
      transcriptMutation: current.transcriptMutations[appSessionId],
      restore: current.sessionRestore[appSessionId],
      olderCursor: current.historyCursor[appSessionId],
      loadingOlder: current.historyLoadingOlder[appSessionId] ?? false,
      toolActivity: current.toolActivity,
    }),
    shallowEqual,
  );
  const live = sessionIsLive(session);
  const streamingTextEvent = primaryStreamingTextEvent(
    state.transcript,
    state.transcriptMutation,
    live,
  );

  const loadEarlier = () => {
    if (!state.olderCursor || state.loadingOlder) return;
    dispatch({ type: 'SESSION_HISTORY_LOADING_OLDER', appSessionId });
    loadSessionHistory(appSessionId, state.olderCursor, HISTORY_PAGE_EVENTS);
  };

  const retryRestore = () => {
    dispatch({ type: 'SESSION_RESTORE_START', appSessionId });
    loadSessionHistory(appSessionId);
  };

  let body: ReactNode;
  if (state.transcript.length > 0)
    body = (
      <MessageFeed
        events={state.transcript}
        pending={live}
        streamingTextEvent={streamingTextEvent}
        cwd={session.cwd}
        scrollElementRef={follow.scrollRef}
        onListResize={follow.followLatest}
        density={state.toolActivity.density}
        inlineDiffs={state.toolActivity.inlineDiffs}
        turnSteps={<TurnSteps key={appSessionId} appSessionId={appSessionId} plan />}
        inProject
      />
    );
  else if (state.restore?.status === 'failed')
    body = (
      <div role="alert" className="flex flex-col items-center gap-2 pt-6 text-center">
        <span className="text-body text-primary">Couldn&apos;t load this conversation</span>
        {state.restore.error && (
          <span className="text-caption text-pretty text-muted">{state.restore.error}</span>
        )}
        <Button size="sm" onClick={retryRestore}>
          Retry
        </Button>
      </div>
    );
  else
    body = (
      <p className="pt-6 text-center text-body text-muted">
        {state.restore?.status === 'loading' ? 'Loading conversation…' : empty}
      </p>
    );

  return (
    <div ref={follow.scrollRef} className="min-h-0 flex-1 overflow-y-auto">
      <div className={className}>
        {state.olderCursor && (
          <div className="pb-2 text-center">
            <Button variant="ghost" size="sm" disabled={state.loadingOlder} onClick={loadEarlier}>
              {state.loadingOlder ? 'Loading earlier messages…' : 'Show earlier messages'}
            </Button>
          </div>
        )}
        {body}
      </div>
    </div>
  );
}
