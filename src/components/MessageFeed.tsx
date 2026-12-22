import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import type { TranscriptEvent } from '@droidex/protocol';
import { SpecRenderer } from './SpecRenderer';
import type { FileChange } from '../lib/diff';
import type { OpenReviewFileHandler } from '../lib/reviewFocus';
import { ProseFileLinks } from './transcript/ProseFileLink';
import { useGitEnvironment } from '../hooks/useGitEnvironment';
import { useToolMarkCatalog } from './transcript/toolSourceMark';
import {
  childSessionTargetFromEvent,
  type ChildSessionActivity,
  type ChildSessionTarget,
} from '../lib/childSessions';
import { DEFAULT_TOOL_ACTIVITY, type ToolActivityDensity } from '../lib/toolActivity';
import type { ConversationViewportLayout } from '../hooks/conversationViewportAnchor';
import { useStreamingActivity } from '../hooks/streamingText';
import { hasAppBlock } from './appBlockRuntime';
import { asChunkedSequence } from '../lib/chunkedSequence';
import { ConversationList, type ConversationListHandle } from './ConversationList';
import { shouldAnimateFeedRow } from './conversationListState';
import { FeedRow } from './messageFeedRows';
import { ProjectTranscript } from './transcript/projectTranscript';
import { WorktreeCreatedCard } from './WorktreeCreatedCard';
import {
  appendedFeedItemKeysFromProjection,
  firstUnreadItemIndex,
  isCopyableFinalResponse,
  forkOffer,
  lastInheritedItemIndex,
  projectFinalResponseKeys,
  type FinalResponseKeyState,
} from './messageFeedState';
import {
  buildFeed,
  isCompactingStatus,
  isCompactionDivider,
  isSettingsStatus,
  startsTurn,
  type FeedItem,
} from './chatFeed';
import {
  groupTurns,
  liveExecutionTurnStart,
  tailTimestamp,
  trailingSubagentPoll,
} from './chatFeedTurns';
import { isSpecEcho } from './chat';
import {
  Expand,
  ForkedFromDivider,
  NewRepliesDivider,
  WorkingIndicator,
} from './transcript/primitives';
import { CardHeader } from './transcript/CardHeader';
import { TimeDivider, turnBreakTime } from './transcript/TimeDivider';

/* ── Collapsed spec card shown inline in chat (chevron to expand) ── */
const InlineSpecCard = memo(function InlineSpecCard({
  content,
  onOpenWiki,
}: {
  content: string;
  onOpenWiki?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const title = useMemo(
    () => /^#{1,3}\s+(.+)$/m.exec(content)?.[1]?.trim() ?? 'Specification',
    [content],
  );
  const sections = useMemo(() => (content.match(/^#{1,3}\s+/gm) ?? []).length, [content]);

  return (
    <Card elevation="flat">
      <CardHeader
        open={expanded}
        onToggle={() => {
          setExpanded((e) => !e);
        }}
        title={title}
        meta={sections > 0 ? `${String(sections)} sections` : undefined}
        action={
          onOpenWiki && (
            <Button size="sm" onClick={onOpenWiki}>
              Read spec
            </Button>
          )
        }
      />
      <Expand open={expanded}>
        <div className="px-4 pb-4 pt-2">
          <SpecRenderer content={content} />
        </div>
      </Expand>
    </Card>
  );
});

/* ── The activity feed (list only; parent owns the scroll container) ── */
export function MessageFeed({
  events,
  items: providedItems,
  conversationKey,
  pending,
  streamingTextEvent,
  cwd,
  onOpenDiff,
  onOpenReviewFile,
  onOpenChildSession,
  childSessionActivity,
  groupChildSessions: dockEnabled = false,
  onFork,
  forking = false,
  forkedFrom,
  unreadMark,
  specContent,
  onOpenSpecWiki,
  createdWorktreePath,
  onMountedRowsChange,
  onListResize,
  onRowsMeasure,
  scrollElementRef,
  viewportLayoutRef,
  listRef,
  initialScrollOffset,
  initialPinned = true,
  updateKind = 'full',
  rebuiltFromItemIndex = 0,
  density = DEFAULT_TOOL_ACTIVITY.density,
  inlineDiffs = DEFAULT_TOOL_ACTIVITY.inlineDiffs,
  inProject,
  dividers,
  pendingSteers,
  turnSteps,
  needsYou,
}: {
  events: TranscriptEvent[];
  items?: FeedItem[];
  conversationKey?: string | null;
  pending: boolean;
  // The transcript event still receiving streamed text, identified from the
  // transcript mutation even when tool rows after it make it non-tail.
  streamingTextEvent?: TranscriptEvent;
  cwd?: string;
  onOpenDiff?: (c: FileChange) => void;
  onOpenReviewFile?: OpenReviewFileHandler;
  onOpenChildSession?: (target: ChildSessionTarget) => void;
  childSessionActivity?: (target: ChildSessionTarget) => ChildSessionActivity | undefined;
  // When set (normal chat sessions only), the per-spawn child session lines are
  // replaced by one agent monitor card at the first spawn's position.
  // One feed item per wave of spawned agents, with their polls hidden.
  groupChildSessions?: boolean;
  // Offered under final responses once the chat is idle. The latest forks the
  // whole conversation; an earlier one forks through itself at its point.
  onFork?: (forkPointId?: string) => void;
  forking?: boolean;
  // Set on a forked chat: a divider marks where its inherited history ends.
  forkedFrom?: { forkedAt: number; onOpenSource: () => void };
  // Set on a chat opened with unread replies: a divider marks where they start.
  unreadMark?: { lastSeenAt: number; openedAt: number };
  specContent?: string;
  onOpenSpecWiki?: () => void;
  createdWorktreePath?: string;
  onMountedRowsChange?: (count: number) => void;
  onListResize?: () => void;
  onRowsMeasure?: () => void;
  scrollElementRef?: RefObject<HTMLElement | null>;
  viewportLayoutRef?: RefObject<ConversationViewportLayout | null>;
  listRef?: RefObject<ConversationListHandle | null>;
  initialScrollOffset?: number;
  initialPinned?: boolean;
  updateKind?: 'full' | 'append' | 'prepend';
  rebuiltFromItemIndex?: number;
  // Render-only tool-activity detail level; forwarded to every row.
  density?: ToolActivityDensity;
  // Whether folded diff runs render expanded by default.
  inlineDiffs?: boolean;
  inProject?: boolean;
  // Dividers drawn above the messages with these event ids, such as where a
  // Project's conversation moves on to its next lead's chat.
  dividers?: ReadonlyMap<string, ReactNode>;
  // Steers the model has not taken in yet; they follow the transcript.
  pendingSteers?: ReactNode;
  // The running turn's plan and agents, under its latest note.
  turnSteps?: ReactNode;
  // What the chats this chat started wait on the user for; it ends the feed.
  needsYou?: ReactNode;
}) {
  // Child session cards, waiting label, and live timers are enabled only for the
  // chat/spec feed (which supplies onOpenChildSession). Per-turn change summaries
  // are gated separately on onOpenReviewFile: Mission Control supplies
  // onOpenChildSession for its orchestrator view but has no Review tab to open
  // files in, so non-interactive Changes cards must not appear there.
  const rich = !!onOpenChildSession;
  const changes = !!onOpenReviewFile;

  // The parent rebuilds these callbacks every streaming token (they close over
  // the growing transcript). Wrap them in stable identities that read the latest
  // version through a ref, so the memoized FeedItemView can actually skip
  // unchanged items instead of re-rendering the whole feed on every token. Keep
  // them undefined when the parent supplies no handler, so absent affordances
  // (e.g. non-clickable diffs in the chat feed) stay absent.
  const cbRef = useRef({ onOpenDiff, onOpenReviewFile, onOpenChildSession, onFork });
  useLayoutEffect(() => {
    cbRef.current = { onOpenDiff, onOpenReviewFile, onOpenChildSession, onFork };
  }, [onOpenDiff, onOpenReviewFile, onOpenChildSession, onFork]);
  const callbacks = useMemo(
    () => ({
      onOpenDiff: (change: FileChange) => cbRef.current.onOpenDiff?.(change),
      onOpenReviewFile: (path: string, change?: FileChange) =>
        cbRef.current.onOpenReviewFile?.(path, change),
      onOpenChildSession: (target: ChildSessionTarget) =>
        cbRef.current.onOpenChildSession?.(target),
      onFork: (forkPointId?: string) => cbRef.current.onFork?.(forkPointId),
    }),
    [],
  );
  const stableOnOpenReviewFile = onOpenReviewFile ? callbacks.onOpenReviewFile : undefined;
  // Review also reads from the workspace's Git worktree; the chat's link host
  // already polls this same entry, so reading it here starts no new work.
  const worktreeRoot =
    useGitEnvironment(cwd && stableOnOpenReviewFile ? cwd : '', 'worktree').env?.worktreePath ??
    undefined;

  // With the subagents dock, each contiguous run of spawns becomes one wave
  // item: the dock card renders right where that turn spawned its agents (live
  // while the turn is in flight) and folds into the turn's Worked group once
  // the turn completes.
  // A Project leaves out what neither its lead nor the user acts on there: no row, no gap.
  const project = useContext(ProjectTranscript);
  const items = useMemo(() => {
    const feed =
      providedItems ??
      groupTurns(
        buildFeed(events, { childSessionCards: rich, groupChildSessions: dockEnabled }),
        pending,
        specContent,
        changes,
        { foldLiveTurn: density === 'compact', project: project ?? undefined },
      );
    return asChunkedSequence(project ? feed.filter((item) => !project.hidesItem(item)) : feed);
  }, [providedItems, events, pending, rich, changes, specContent, dockEnabled, density, project]);
  // Rows before the live turn are settled: interrupted calls never receive
  // results, so only the live turn may treat them as in flight.
  const liveTurnFrom = useMemo(() => liveExecutionTurnStart(items), [items]);
  const feedIdentity =
    conversationKey ?? `${events[0]?.appSessionId ?? ''}:${events[0]?.sourceSessionId ?? ''}`;
  const renderedFeedRef = useRef<{ identity: string; items: FeedItem[] } | null>(null);
  const previousFeed = renderedFeedRef.current;
  useEffect(() => {
    renderedFeedRef.current = {
      identity: feedIdentity,
      items,
    };
  }, [feedIdentity, items]);
  // Track item identity (not list index) so prepended older-history items and
  // every already-rendered item stay still; only genuinely appended tail items
  // enter with the rise animation.
  const animateKeys = appendedFeedItemKeysFromProjection(
    items,
    previousFeed,
    feedIdentity,
    updateKind,
    rebuiltFromItemIndex,
  );
  const enteredKeys = useMemo(() => new Set<string>(), [feedIdentity]);
  // Coalesced bursts that append multiple rows together skip entrance animations
  // so transient layers do not pile up while streaming; prompts and calm turns still animate.
  const isBurst = animateKeys.size > 1;
  const recordEntrance = useCallback(
    (key: string) => {
      enteredKeys.add(key);
    },
    [enteredKeys],
  );

  // The copy button appears only on a turn's final model response.
  const finalResponseStateRef = useRef<FinalResponseKeyState | null>(null);
  const finalResponseState = useMemo(
    () => projectFinalResponseKeys(finalResponseStateRef.current, feedIdentity, items, updateKind),
    [feedIdentity, items, updateKind],
  );
  useEffect(() => {
    finalResponseStateRef.current = finalResponseState;
  }, [finalResponseState]);
  const worktreeInsertAfter = createdWorktreePath
    ? items.findIndex((item) => item.type === 'message' && item.event.author === 'user')
    : -1;
  const forkDividerAfter = forkedFrom ? lastInheritedItemIndex(items, forkedFrom.forkedAt) : -1;
  const newRepliesFrom = useMemo(
    () => (unreadMark ? firstUnreadItemIndex(items, unreadMark) : -1),
    [items, unreadMark],
  );

  const lastIdx = items.length - 1;
  // The chat's own latest reply: a changes row can follow it, and a native
  // subagent's replies share the chat's id but are not the chat speaking.
  let lastReplyIdx = lastIdx;
  while (lastReplyIdx >= 0 && !isOwnReply(items[lastReplyIdx])) lastReplyIdx -= 1;
  // While a turn runs, the reply before it keeps saying what the chat has going
  // on, such as Auto-fix fixing its pull request.
  let settledReplyIdx = pending ? Math.min(lastReplyIdx, liveTurnFrom - 1) : lastReplyIdx;
  while (settledReplyIdx >= 0 && !isOwnReply(items[settledReplyIdx])) settledReplyIdx -= 1;
  // Empty feeds are real (a fresh session), so the tail is genuinely optional.
  const last: FeedItem | undefined = lastIdx >= 0 ? items[lastIdx] : undefined;
  // Tool rows wear their MCP server's mark; the catalog follows this
  // transcript's workspace.
  useToolMarkCatalog(cwd);
  const showSpecCard = (specContent?.length ?? 0) > 0;

  // Compaction is in progress when the latest status line announces it and no
  // completion marker has arrived yet. Drives the centered "Compacting…" shimmer.
  const compacting = pending && last?.type === 'status' && isCompactingStatus(last.event.text);

  // A child session line or wave self-indicates only while it is still running (it
  // shows its own "Running … <timer>"). Once it completes, the orchestrator may
  // still be working, so let the global cue show instead of looking idle.
  const lastChildSessionRunning =
    last?.type === 'child_session' &&
    childSessionActivity?.(childSessionTargetFromEvent(last.event))?.status === 'running';
  const lastWaveRunning =
    last?.type === 'child_sessions' &&
    last.events.some(
      (event) => childSessionActivity?.(childSessionTargetFromEvent(event))?.status === 'running',
    );
  // One live cue at a time. While the tail message streams, its caret is the
  // cue; Working takes over the moment the stream idles so a token gap never
  // reads as completion. Thinking, status, and running-child tails already
  // convey pending work; a settings line or compaction divider is a static
  // marker, and the turn can run on behind it for minutes before streaming.
  const tailIsReply = last?.type === 'message' && last.event.author !== 'user';
  const tailText = tailIsReply ? (last.event.text ?? '') : '';
  const tailSelfIndicates =
    !!last &&
    (last.type === 'thinking' ||
      // An App tail shows its own "Building interactive app" progress.
      (tailIsReply && hasAppBlock(tailText)) ||
      (last.type === 'status' &&
        !isSettingsStatus(last.event) &&
        !isCompactionDivider(last.event)) ||
      (last.type === 'child_session' && lastChildSessionRunning) ||
      lastWaveRunning);
  // While the parent polls its subagents nothing in the feed represents that
  // work, so the cue speaks for it and the settled tail stops animating.
  const subagentPoll = useMemo(
    () => trailingSubagentPoll(events, dockEnabled),
    [events, dockEnabled],
  );
  // Mirrors the tail message's own caret timing (same text, same idle window),
  // so the hand-off from caret to Working is seamless.
  // A tail that only echoes the pinned spec shows no caret of its own, so the
  // Working cue speaks for it.
  const tailTyping = useStreamingActivity(
    tailIsReply ? last.event.appSessionId : '',
    tailText,
    pending &&
      tailIsReply &&
      !subagentPoll &&
      !hasAppBlock(tailText) &&
      !isSpecEcho(tailText, specContent),
  );
  // A running fold counts the turn up itself and is its one live cue.
  const showWorking =
    pending &&
    !tailTyping &&
    !hasRunningFold(items) &&
    // A running wave already shows each agent's own Running line, so the poll
    // cue would only repeat it.
    (subagentPoll ? !lastWaveRunning : !tailSelfIndicates);
  // Time the check from the poll itself; the visible tail can be minutes old.
  const workingStart = rich ? (subagentPoll?.ts ?? tailTimestamp(last)) : undefined;

  return (
    // A reply's prose names files as it works; inside the transcript those
    // mentions are live and open in Review, the same handler a tool row uses.
    // A mention is only a path, so it needs a workspace to be read from, unlike
    // a captured change that carries its own diff.
    <ProseFileLinks
      onOpenReviewFile={cwd ? stableOnOpenReviewFile : undefined}
      workspaceRoot={cwd}
      worktreeRoot={worktreeRoot}
    >
      <div className="space-y-4">
        {showSpecCard && (
          <div className="mx-auto min-w-0 max-w-transcript">
            <InlineSpecCard content={specContent ?? ''} onOpenWiki={onOpenSpecWiki} />
          </div>
        )}

        <ConversationList
          items={items}
          conversationKey={conversationKey}
          updateKind={updateKind}
          rebuiltFromItemIndex={rebuiltFromItemIndex}
          scrollElementRef={scrollElementRef}
          viewportLayoutRef={viewportLayoutRef}
          listRef={listRef}
          initialScrollOffset={initialScrollOffset}
          initialPinned={initialPinned}
          onMountedRowsChange={onMountedRowsChange}
          onResize={onListResize}
          onMeasure={onRowsMeasure}
        >
          {(item, index) => {
            const fork = pending || !onFork ? undefined : forkOffer(item, finalResponseState);
            const breakTime = turnBreakTime(items, index);
            return (
              <>
                {breakTime !== undefined ? (
                  <div className="mx-auto min-w-0 max-w-transcript">
                    <TimeDivider ts={breakTime} />
                  </div>
                ) : null}
                {item.type === 'message' && dividers?.get(item.event.id)}
                {index === newRepliesFrom ? (
                  <div className="mx-auto mb-4 min-w-0 max-w-transcript">
                    <NewRepliesDivider />
                  </div>
                ) : null}
                <FeedRow
                  item={item}
                  animateOnMount={
                    shouldAnimateFeedRow(item, animateKeys, enteredKeys) &&
                    ((item.type === 'message' && item.event.author === 'user') || !isBurst)
                  }
                  onEnter={recordEntrance}
                  followsTurn={index > 0 && breakTime === undefined && opensTurn(item)}
                  live={pending && index === lastIdx && !subagentPoll}
                  textStreaming={
                    (pending && index === lastIdx && !subagentPoll) ||
                    (item.type === 'message' && item.event === streamingTextEvent)
                  }
                  sessionLive={pending && index >= liveTurnFrom}
                  compacting={compacting && index === lastIdx}
                  cwd={cwd}
                  onOpenDiff={onOpenDiff ? callbacks.onOpenDiff : undefined}
                  onOpenReviewFile={stableOnOpenReviewFile}
                  onOpenChildSession={rich ? callbacks.onOpenChildSession : undefined}
                  childSessionActivity={childSessionActivity}
                  liveTiming={rich}
                  specContent={specContent}
                  density={density}
                  inlineDiffs={inlineDiffs}
                  inProject={inProject}
                  isFinalResponse={isCopyableFinalResponse(item.key, finalResponseState, pending)}
                  isLatestReply={index === settledReplyIdx}
                  onFork={fork ? callbacks.onFork : undefined}
                  forkPointId={fork?.forkPointId}
                  forking={fork ? forking : undefined}
                />
                {index === worktreeInsertAfter && createdWorktreePath ? (
                  <div className="mx-auto min-w-0 max-w-transcript">
                    <WorktreeCreatedCard path={createdWorktreePath} />
                  </div>
                ) : null}
                {index === forkDividerAfter && forkedFrom ? (
                  <div className="mx-auto min-w-0 max-w-transcript">
                    <ForkedFromDivider onOpenSource={forkedFrom.onOpenSource} />
                  </div>
                ) : null}
              </>
            );
          }}
        </ConversationList>

        {/* The tail reads top down the way the turn does: what the user said
            into it, what it is working through, then the live cue. */}
        {pendingSteers}
        {turnSteps}
        {showWorking && (
          <div className="mx-auto min-w-0 max-w-transcript">
            <WorkingIndicator
              label={feedWorkingLabel(last, subagentPoll !== undefined)}
              startTs={workingStart}
            />
          </div>
        )}
        {needsYou}
      </div>
    </ProseFileLinks>
  );
}

// A steer is a prompt too, but it speaks inside the turn it was sent into.
function opensTurn(item: FeedItem): boolean {
  return item.type === 'turn_skeleton' || (item.type === 'message' && startsTurn(item.event));
}

function hasRunningFold(items: readonly FeedItem[]): boolean {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i];
    if (item.type === 'worked') return item.runningSince != null;
    if (item.type === 'message' && startsTurn(item.event)) return false;
  }
  return false;
}

function feedWorkingLabel(last: FeedItem | undefined, pollingSubagents: boolean): string {
  if (pollingSubagents) return 'Checking subagents';
  if (last?.type === 'tools') return 'Running';
  if (last?.type === 'diff' || last?.type === 'diffs') return 'Updating files';
  return 'Working';
}

function isOwnReply(item: FeedItem): boolean {
  return item.type === 'message' && item.event.author !== 'user' && item.event.role === 'primary';
}
