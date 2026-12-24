import { useMemo, type ReactNode } from 'react';
import { CornerDownLeft, GitFork } from '@droidex/icons';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../../hooks/useStore';
import { useForkChat, useForkPending } from '../../hooks/useForkChat';
import { useSessionHistory } from '../../hooks/useSessionHistory';
import { useFollowLatest } from '../../hooks/useFollowLatest';
import type { SessionRestore } from '../../hooks/storeChildSession';
import { PROVIDER_LABELS, PROVIDER_MARKS } from '../../features/providers/providerIdentity';
import { interruptSession, loadSessionHistory } from '../../lib/commands';
import { sessionIsLive } from '../../lib/sessions';
import { MAX_RUNNING_SIDE_CHATS } from '../../lib/sideChats';
import { classifyEvent } from '../../lib/transcript';
import { primaryStreamingTextEvent } from '../../lib/transcriptMutation';
import type { SessionSummary, TranscriptEvent } from '@droidex/protocol';
import AskUserInline from '../AskUserInline';
import { MessageFeed } from '../MessageFeed';
import { ModelIcon } from '../ModelIcon';
import PermissionInline from '../PermissionInline';
import PlanApprovalInline from '../PlanApprovalInline';
import { Button } from '../ui/Button';
import { ChatDraftContext } from '../../features/composer-drafts/chatDraft';
import { SideChatComposer } from './SideChatComposer';
import { useSideChatDraft } from './useSideChatDraft';
import { SideChatHeader, SideChatHeaderButton } from './SideChatHeader';
import { runningSideChatCount, sendToSideChat } from './useAskSideChat';
import { BackButton } from '../ui/BackButton';

const EMPTY_TRANSCRIPT: TranscriptEvent[] = [];
const SIDE_CHAT_HISTORY_PAGE_EVENTS = 240;

/* One side chat: its question and answers, and a composer to keep asking. It
   shows only what happened after it branched; the copied conversation above
   that is the source chat's, already on screen beside it. Its answer can be
   attached to the main composer, or the whole side chat can carry on as a chat
   of its own. */

export function SideChatDetail({
  sourceAppSessionId,
  session,
  wide,
  controls,
  onBack,
}: {
  sourceAppSessionId: string;
  session: SessionSummary;
  // Given the whole content row, the conversation takes the chat's measure.
  wide: boolean;
  controls: ReactNode;
  // Present when this is an earlier side chat rather than the session's current one.
  onBack?: () => void;
}) {
  const { appSessionId } = session;
  const dispatch = useStoreDispatch();
  const draft = useSideChatDraft(`chat:${appSessionId}`);
  const forkChat = useForkChat();
  const forking = useForkPending(appSessionId);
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
      running: runningSideChatCount(current, sourceAppSessionId),
    }),
    shallowEqual,
  );
  const { transcript } = state;
  const forkedAt = session.lineage?.forkedAt ?? 0;
  // A side chat on another model starts with its copied history serialized
  // for that model, which the daemon records as a compaction; it is not one
  // the user needs to see here.
  const events = useMemo(
    () => transcript.filter((event) => event.ts >= forkedAt && event.kind !== 'compaction'),
    [transcript, forkedAt],
  );
  const reply = latestReply(events);
  // The restored window is the chat's latest page. Only when it starts after
  // the branch point can older side-chat messages still be missing from it.
  const olderCursor =
    transcript.length > 0 && transcript[0].ts >= forkedAt ? state.olderCursor : undefined;
  const live = sessionIsLive(session);
  const streamingTextEvent = primaryStreamingTextEvent(transcript, state.transcriptMutation, live);

  const { scrollRef, followLatest, pinToLatest } = useFollowLatest();

  const continueAsChat = (forkPointId?: string) => {
    forkChat(appSessionId, session.title, forkPointId);
  };

  const loadEarlier = () => {
    if (!olderCursor || state.loadingOlder) return;
    dispatch({ type: 'SESSION_HISTORY_LOADING_OLDER', appSessionId });
    loadSessionHistory(appSessionId, olderCursor, SIDE_CHAT_HISTORY_PAGE_EVENTS);
  };

  const retryRestore = () => {
    dispatch({ type: 'SESSION_RESTORE_START', appSessionId });
    loadSessionHistory(appSessionId);
  };

  const send = (text: string) => {
    if (!sendToSideChat(dispatch, appSessionId, text)) return false;
    pinToLatest();
    return true;
  };

  return (
    <div data-testid="side-chat-detail" className="flex min-h-0 flex-1 flex-col">
      <SideChatHeader controls={controls}>
        {onBack && <BackButton to="side chat" onClick={onBack} className="-ml-1.5" />}
        <span title={PROVIDER_LABELS[session.provider]} className="flex shrink-0">
          <ModelIcon provider={PROVIDER_MARKS[session.provider]} size={15} />
        </span>
        <span
          title={session.title}
          className="min-w-0 flex-1 truncate text-body-strong text-primary"
        >
          {session.title}
        </span>
        <SideChatHeaderButton
          label="Send answer to chat"
          disabled={live || !reply}
          onClick={() => {
            dispatch({ type: 'ATTACH_SIDE_CHAT_REPLY', sourceAppSessionId, reply });
          }}
          icon={CornerDownLeft}
        />
        <SideChatHeaderButton
          label={forking ? 'Opening as chat…' : 'Continue as chat'}
          disabled={live || forking}
          onClick={() => {
            continueAsChat();
          }}
          icon={GitFork}
        />
      </SideChatHeader>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
        <div className={`min-w-0 px-4 py-3 ${wide ? 'mx-auto max-w-4xl px-6 py-6' : ''}`}>
          {olderCursor && (
            <div className="pb-2 text-center">
              <Button variant="ghost" size="sm" disabled={state.loadingOlder} onClick={loadEarlier}>
                {state.loadingOlder ? 'Loading earlier messages…' : 'Show earlier messages'}
              </Button>
            </div>
          )}
          {events.length > 0 ? (
            <ChatDraftContext.Provider value={draft.edit}>
              <MessageFeed
                events={events}
                pending={live}
                streamingTextEvent={streamingTextEvent}
                cwd={session.cwd}
                scrollElementRef={scrollRef}
                onListResize={followLatest}
                density={state.toolActivity.density}
                inlineDiffs={state.toolActivity.inlineDiffs}
                onFork={continueAsChat}
                forking={forking}
              />
            </ChatDraftContext.Provider>
          ) : (
            <SideChatEmptyState restore={state.restore} onRetry={retryRestore} />
          )}
        </div>
      </div>

      <div className="shrink-0 px-3 empty:hidden">
        <PlanApprovalInline appSessionId={appSessionId} />
        <PermissionInline appSessionId={appSessionId} />
        <AskUserInline appSessionId={appSessionId} className="mb-2.5" />
        <AskUserInline appSessionId={appSessionId} className="mb-2.5" whileWorking />
      </div>

      <SideChatComposer
        draft={draft}
        placeholder="Ask a follow-up"
        live={live}
        {...(!live && state.running >= MAX_RUNNING_SIDE_CHATS
          ? { blockedReason: `${String(MAX_RUNNING_SIDE_CHATS)} side chats running` }
          : {})}
        onSend={send}
        onStop={() => {
          interruptSession(appSessionId);
        }}
      />
    </div>
  );
}

function SideChatEmptyState({
  restore,
  onRetry,
}: {
  restore: SessionRestore | undefined;
  onRetry: () => void;
}) {
  if (restore?.status === 'failed') {
    return (
      <div className="flex flex-col items-center gap-2 pt-6 text-center">
        <span className="text-body text-balance text-primary">
          Couldn&apos;t load this side chat
        </span>
        {restore.error && (
          <span className="text-caption text-pretty text-muted">{restore.error}</span>
        )}
        <Button size="sm" onClick={onRetry}>
          Retry
        </Button>
      </div>
    );
  }
  return (
    <p className="pt-6 text-center text-body text-muted">
      {restore?.status === 'loading' ? 'Loading side chat…' : 'Nothing in this side chat yet.'}
    </p>
  );
}

function latestReply(events: readonly TranscriptEvent[]): string {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.role !== 'primary' || classifyEvent(event) !== 'assistant_chat') continue;
    const text = typeof event.text === 'string' ? event.text.trim() : '';
    if (text) return text;
  }
  return '';
}
