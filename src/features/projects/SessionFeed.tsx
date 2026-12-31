import { Fragment, useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import type { TranscriptEvent } from '@droidex/protocol';
import {
  shallowEqual,
  useStoreDispatch,
  useStoreSelector,
  type AppState,
} from '../../hooks/useStore';
import { useSessionHistory } from '../../hooks/useSessionHistory';
import { useFollowLatest } from '../../hooks/useFollowLatest';
import { loadSessionHistory } from '../../lib/commands';
import { primaryStreamingTextEvent } from '../../lib/transcriptMutation';
import { createChatFeedProjector } from '../../components/chatFeedProjector';
import { MessageFeed } from '../../components/MessageFeed';
import TurnSteps from '../../components/transcript/TurnSteps';
import { MessageBubble, type MessageBubbleView } from '../../components/transcript/messageBubble';
import { ProjectTranscript } from '../../components/transcript/projectTranscript';
import { PendingSteers } from '../../components/transcript/PendingSteers';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { firstShownChat, readToStart } from './projectFeed';

const EMPTY_TRANSCRIPT: TranscriptEvent[] = [];
const HISTORY_PAGE_EVENTS = 240;
// The worker's column is narrower than the lead's, so its replies read a size down.
const COMPACT_PROSE =
  '[--font-size-prose:var(--font-size-body)] [--line-height-prose:var(--line-height-body)]';

/** Something shown in the conversation that its chats do not record. */
export interface FeedNote {
  key: string;
  /** The event that was latest when it happened; undefined before the conversation had any. */
  after: string | undefined;
  node: ReactNode;
}

/** One chat of a Project conversation, oldest first. */
export interface FeedPart {
  appSessionId: string;
  /** Drawn where this chat takes over from the one before it. */
  divider?: ReactNode;
  /** The chat opened while the feed showed it, so the chats before it stay while its history loads. */
  opened?: boolean;
}

/* A Project chat's conversation: the lead's in the main pane, across every
   lead it has had, and a worker's in the panel. Whoever shows it owns what
   sits below. */
export function SessionFeed({
  parts,
  live,
  opening,
  cwd,
  className,
  empty,
  compact = false,
  notes,
  noteOf,
  leaves,
  hides,
  tail,
  head,
  bubble,
}: {
  parts: readonly FeedPart[];
  /** The latest chat is taking a turn. */
  live: boolean;
  /** The message that is opening the next chat, last until that chat has it. */
  opening?: TranscriptEvent;
  cwd: string | undefined;
  /** The column the conversation reads in. */
  className: string;
  /** Shown before the chat has said anything. */
  empty: ReactNode;
  compact?: boolean;
  /** Each drawn before the first prompt after its event, or after the conversation until one comes. */
  notes?: readonly FeedNote[];
  /** An event's own note, which it is drawn as in place of its row; null keeps the row. */
  noteOf?: (event: TranscriptEvent) => ReactNode;
  /** Ids of events another row already shows, such as an answer drawn under its question. */
  leaves?: ReadonlySet<string>;
  /** What the conversation leaves out, the same function on every draw. */
  hides?: (event: TranscriptEvent) => boolean;
  /** Drawn after the conversation, such as a lead that takes over on its next turn. */
  tail?: ReactNode;
  /** Drawn above the conversation in the same scroll, which then opens at the top. */
  head?: ReactNode;
  /** Reads as messages: each side's words in this, the work between them folded, a short chat at the foot. */
  bubble?: MessageBubbleView;
}) {
  const texting = bubble !== undefined;
  // Owned here, so the scroll is followed from the moment the chat appears.
  const follow = useFollowLatest(head === undefined);
  const dispatch = useStoreDispatch();
  const latest = parts.at(-1)?.appSessionId;
  const ids = parts.map((part) => part.appSessionId).join(' ');
  const state = useStoreSelector((current) => feedState(current, ids), sameFeed);

  const first = firstShownChat(
    state.chats.map((chat, index) => ({ ...chat, opened: parts[index].opened })),
  );
  const oldest = parts.at(first);
  const oldestChat = state.chats.at(first);

  const { events: all, dividers } = useMemo(() => {
    const shown: TranscriptEvent[][] = [];
    const marks = new Map<string, ReactNode>();
    parts.slice(first).forEach((part, index) => {
      const transcript = state.chats[first + index].transcript;
      const anchor = transcript.find((event) => event.kind === 'text');
      if (part.divider && anchor && (index > 0 || readToStart(state.chats[first])))
        marks.set(anchor.id, part.divider);
      shown.push(transcript);
    });
    if (opening) shown.push([opening]);
    // One chat keeps its transcript's identity, so the feed's own memos hold.
    const joined = shown.length === 1 ? shown[0] : shown.flat().filter((event) => !hides?.(event));
    return { events: joined, dividers: marks };
  }, [parts, first, state.chats, opening, hides]);

  const { events, ownNotes } = useMemo(
    () => eventNotes(leaves?.size ? all.filter(({ id }) => !leaves.has(id)) : all, noteOf),
    [all, noteOf, leaves],
  );
  const placed = useMemo(
    () => placeNotes(events, dividers, [...ownNotes, ...(notes ?? [])], texting),
    [events, dividers, ownNotes, notes, texting],
  );

  // Writing a message goes to it, wherever the conversation was being read.
  const { pinToLatest } = follow;
  const sent = texting
    ? events.findLast(({ kind, author }) => kind === 'text' && author === 'user')?.id
    : undefined;
  useLayoutEffect(() => {
    if (sent) pinToLatest();
  }, [sent, pinToLatest]);

  const last = state.chats.at(-1);
  const streamingTextEvent = last
    ? primaryStreamingTextEvent(last.transcript, last.mutation, live)
    : undefined;

  const loadEarlier = () => {
    if (!oldest || !oldestChat?.olderCursor || oldestChat.loadingOlder) return;
    dispatch({ type: 'SESSION_HISTORY_LOADING_OLDER', appSessionId: oldest.appSessionId });
    loadSessionHistory(oldest.appSessionId, oldestChat.olderCursor, HISTORY_PAGE_EVENTS);
  };

  // A shown chat whose history failed: the latest, or an earlier lead's the feed reached.
  const failedAt = state.chats.findLastIndex(
    (chat, index) => index >= first && chat.restore?.status === 'failed',
  );
  const failed = failedAt >= 0 ? parts[failedAt].appSessionId : undefined;
  const failedRestore = state.chats.at(failedAt)?.restore;
  const retryRestore = () => {
    if (!failed) return;
    dispatch({ type: 'SESSION_RESTORE_START', appSessionId: failed });
    loadSessionHistory(failed);
  };

  const failure = failed && (
    <div role="alert" className="flex flex-col items-center gap-2 pt-6 text-center">
      <span className="text-body text-primary">Couldn&apos;t load this conversation</span>
      {failedRestore?.error && (
        <span className="text-caption text-pretty text-muted">{failedRestore.error}</span>
      )}
      <Button size="sm" onClick={retryRestore}>
        Retry
      </Button>
    </div>
  );

  const project = useContext(ProjectTranscript);
  const density = texting ? 'compact' : state.toolActivity.density;
  const single =
    !project && parts.length - first === 1 && !opening && ownNotes.length === 0 && !leaves?.size
      ? parts[first]
      : undefined;
  const projectorRef = useRef<ReturnType<typeof createChatFeedProjector> | null>(null);
  const projection = useMemo(() => {
    if (!single) return undefined;
    projectorRef.current ??= createChatFeedProjector();
    return projectorRef.current({
      conversationKey: single.appSessionId,
      allTranscript: events,
      transcriptMutation: state.chats[first].mutation,
      childSessionId: null,
      pending: live,
      hideEvent: hides,
      options: {
        childSessionCards: false,
        changes: false,
        groupChildSessions: false,
        foldLiveTurn: density === 'compact',
      },
    });
  }, [single, events, state.chats, first, live, density, hides]);

  const loading = last?.restore?.status === 'loading';
  const pendingSteers = latest && <PendingSteers appSessionId={latest} />;
  let body: ReactNode;
  if (events.length > 0)
    body = (
      <>
        <MessageFeed
          events={projection ? projection.visibleTranscript : events}
          items={projection?.feedItems}
          conversationKey={single?.appSessionId}
          updateKind={projection?.updateKind}
          rebuiltFromItemIndex={projection?.rebuiltFromFeedItemIndex}
          pending={live}
          streamingTextEvent={streamingTextEvent}
          cwd={cwd}
          scrollElementRef={follow.scrollRef}
          onListResize={follow.followLatest}
          density={density}
          inlineDiffs={state.toolActivity.inlineDiffs}
          pendingSteers={pendingSteers}
          turnSteps={latest && <TurnSteps key={latest} appSessionId={latest} plan />}
          inProject
          dividers={placed.dividers}
          initialPinned={head === undefined}
          initialScrollOffset={head === undefined ? undefined : 0}
        />
        {failure}
      </>
    );
  else
    body = (
      <>
        {failure ?? (
          // Under a head it sits on the conversation's edge, as its first line would.
          <p className={`text-body text-muted ${head === undefined ? 'pt-6 text-center' : 'py-1'}`}>
            {loading ? (
              // Most are here before it would be read.
              <span className="cue-enter" style={{ animationDelay: '0.5s' }}>
                Loading conversation…
              </span>
            ) : (
              empty
            )}
          </p>
        )}
        {pendingSteers}
      </>
    );

  const column = (
    <div className={cn(className, compact && COMPACT_PROSE, texting && 'space-y-4')}>
      {oldestChat?.olderCursor && (
        <div className="pb-2 text-center">
          <Button
            variant="ghost"
            size="sm"
            disabled={oldestChat.loadingOlder}
            onClick={loadEarlier}
          >
            {oldestChat.loadingOlder ? 'Loading earlier messages…' : 'Show earlier messages'}
          </Button>
        </div>
      )}
      {body}
      {placed.trailing}
      {tail}
    </div>
  );

  // The chat opens at its latest message, so what follows it waits at the foot:
  // a request to approve must not move from under the pointer once it loads.
  const atFoot = texting || (events.length === 0 && (loading || failed !== undefined));

  return (
    <MessageBubble.Provider value={bubble ?? null}>
      <div
        ref={follow.scrollRef}
        className={cn('min-h-0 flex-1 overflow-y-auto', texting && 'scroll-fade-y-end')}
      >
        {parts.map((part) => (
          <ShownChat key={part.appSessionId} appSessionId={part.appSessionId} />
        ))}
        {/* One child, which the scroll follows as it grows. */}
        {head === undefined ? (
          <div className={atFoot ? 'flex min-h-full flex-col justify-end' : undefined}>
            {column}
          </div>
        ) : (
          <div>
            {head}
            {column}
          </div>
        )}
      </div>
    </MessageBubble.Provider>
  );
}

/* Keeps one chat's history loaded while the feed shows it, so it is not
   released as an inactive chat's. */
function ShownChat({ appSessionId }: { appSessionId: string }) {
  const dispatch = useStoreDispatch();
  useLayoutEffect(() => {
    dispatch({ type: 'PROJECT_FEED_SHOWN', appSessionId, shown: true });
    return () => {
      dispatch({ type: 'PROJECT_FEED_SHOWN', appSessionId, shown: false });
    };
  }, [appSessionId, dispatch]);
  useSessionHistory(appSessionId);
  return null;
}

function feedState(current: AppState, ids: string) {
  const chats = (ids ? ids.split(' ') : []).map((appSessionId) => ({
    transcript: Object.hasOwn(current.transcripts, appSessionId)
      ? current.transcripts[appSessionId]
      : EMPTY_TRANSCRIPT,
    mutation: current.transcriptMutations[appSessionId],
    restore: current.sessionRestore[appSessionId],
    loaded: current.historyLoaded[appSessionId] ?? false,
    olderCursor: current.historyCursor[appSessionId],
    loadingOlder: current.historyLoadingOlder[appSessionId] ?? false,
  }));
  return { chats, toolActivity: current.toolActivity };
}

// Compared chat by chat, so a store change elsewhere does not rebuild the joined conversation.
function sameFeed(a: ReturnType<typeof feedState>, b: ReturnType<typeof feedState>): boolean {
  return (
    a.toolActivity === b.toolActivity &&
    a.chats.length === b.chats.length &&
    a.chats.every((chat, index) => shallowEqual(chat, b.chats[index]))
  );
}

// Events drawn as notes leave the conversation, each placed after the event
// still shown before it.
function eventNotes(
  events: TranscriptEvent[],
  noteOf: ((event: TranscriptEvent) => ReactNode) | undefined,
): { events: TranscriptEvent[]; ownNotes: FeedNote[] } {
  if (!noteOf) return { events, ownNotes: [] };
  const shown: TranscriptEvent[] = [];
  const ownNotes: FeedNote[] = [];
  for (const event of events) {
    const node = noteOf(event);
    if (node) ownNotes.push({ key: event.id, after: shown.at(-1)?.id, node });
    else shown.push(event);
  }
  // Unchanged, the conversation keeps its identity, so the feed's own memos hold.
  return { events: ownNotes.length > 0 ? shown : events, ownNotes };
}

// A note joins the divider of the first prompt after its event; until one
// comes, it trails the conversation.
function placeNotes(
  events: readonly TranscriptEvent[],
  dividers: ReadonlyMap<string, ReactNode>,
  notes: readonly FeedNote[],
  texting: boolean,
) {
  if (notes.length === 0) return { dividers, trailing: [] };
  const marks = new Map(dividers);
  const trailing: ReactNode[] = [];
  for (const note of notes) {
    const at = note.after === undefined ? -1 : events.findIndex(({ id }) => id === note.after);
    const prompt =
      note.after !== undefined && at < 0
        ? undefined
        : events.slice(at + 1).find((event) => event.kind === 'text' && event.author === 'user');
    if (prompt)
      marks.set(
        prompt.id,
        <>
          {marks.get(prompt.id)}
          {texting ? <div className="pb-4">{note.node}</div> : note.node}
        </>,
      );
    else trailing.push(<Fragment key={note.key}>{note.node}</Fragment>);
  }
  return { dividers: marks, trailing };
}
