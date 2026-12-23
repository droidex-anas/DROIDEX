import { lazy, memo, Suspense, useContext } from 'react';
import { hasAppBlock } from './appBlockRuntime';
import { isAutomationProposalCall } from '../features/automations/toolNames';
import { ProjectTranscript } from './transcript/projectTranscript';
import { isProjectUpdateCall, isSpawnCall, spawnedChat } from '../lib/tools';
import type { FileChange } from '../lib/diff';
import type { OpenReviewFileHandler } from '../lib/reviewFocus';
import { copyTextForMessage } from '../features/transcript-reach/transcriptMessageCopy';
import { useStreamingActivity } from '../hooks/streamingText';
import {
  childSessionTargetFromEvent,
  type ChildSessionActivity,
  type ChildSessionTarget,
} from '../lib/childSessions';
import { DEFAULT_TOOL_ACTIVITY, type ToolActivityDensity } from '../lib/toolActivity';
import type { TranscriptEvent } from '@droidex/protocol';
import { MessageBody } from './MessageBody';
import { DiffCard } from './DiffView';
import TurnChangesRow from './TurnChangesRow';
import ChatPullRequestCard from './ChatPullRequestCard';
import {
  isCompactionCompleteStatus,
  isSettingsStatus,
  sameFeedEvents,
  type FeedItem,
} from './chatFeed';
import {
  CompactingIndicator,
  CompactionDivider,
  SpokenMark,
  TranscriptNotice,
  TurnSkeleton,
} from './transcript/primitives';
import { ResponseActions } from './transcript/ResponseActions';
import { correlateResults, ThinkingItem } from './transcript/rows';
import { ErrorLine } from './transcript/row';
import { DiffGroup, ToolGroupItem, WorkedGroup } from './transcript/groups';
import { UserBubble } from './transcript/UserBubble';
import { chatNotices, statusNotice } from './transcript/chatNoticeText';
import { ChatNotices } from './transcript/ChatNotices';
import { LazyBoundary } from './ui/LazyBoundary';
import { ChildSessionLine } from './transcript/ChildSessionLine';
import { SpawnCard } from './transcript/SpawnCard';
import { ReportClamp } from './transcript/ReportClamp';

const GeneratedImages = lazy(async () => {
  const module = await import('./media/GeneratedImages');
  return { default: module.GeneratedImages };
});

const AutomationProposalCard = lazy(async () => {
  const module = await import('../features/automations/AutomationProposalCard');
  return { default: module.AutomationProposalCard };
});

// Few chats hold one of these cards, so they load with the first.
const BrowserCard = lazy(() => import('./agent-screen/BrowserCard'));
const ComputerCard = lazy(() => import('./agent-screen/ComputerCard'));
const CanvasArtifactCard = lazy(() => import('../features/canvas/CanvasArtifactCard'));
const KitChip = lazy(() => import('../features/canvas/KitChip'));

const BackgroundLine = lazy(async () => {
  const module = await import('../features/background/BackgroundLine');
  return { default: module.BackgroundLine };
});

interface CallPair {
  call: TranscriptEvent;
  result?: TranscriptEvent;
}

export function splitAutomationProposals(events: TranscriptEvent[]): {
  proposals: CallPair[];
  remaining: TranscriptEvent[];
} {
  const { pairs, remaining } = splitCalls(events, isAutomationProposalCall);
  return { proposals: pairs, remaining };
}

/* A started chat reads as the chat itself, not as a tool call. A spawn that
   was refused started nothing, so it stays an ordinary failed tool row. */
function splitSpawns(events: TranscriptEvent[]): {
  spawns: CallPair[];
  remaining: TranscriptEvent[];
} {
  const spawns = splitCalls(events, isSpawnCall).pairs.filter(
    ({ result }) => !result || spawnedChat(result.text),
  );
  const shown = new Set(spawns.flatMap(({ call, result }) => (result ? [call, result] : [call])));
  return { spawns, remaining: events.filter((event) => !shown.has(event)) };
}

function splitCalls(
  events: TranscriptEvent[],
  matches: (event: TranscriptEvent) => boolean,
): { pairs: CallPair[]; remaining: TranscriptEvent[] } {
  const calls = events.filter(matches);
  if (calls.length === 0) return { pairs: [], remaining: events };
  const { resultByCall } = correlateResults(events);
  const shown = new Set<TranscriptEvent>();
  const pairs = calls.map((call) => {
    const result = resultByCall.get(call);
    shown.add(call);
    if (result) shown.add(result);
    return { call, result };
  });
  return { pairs, remaining: events.filter((event) => !shown.has(event)) };
}

function ToolGroupWithCards({
  events,
  active,
  sessionLive,
  density,
  onOpenReviewFile,
}: {
  events: TranscriptEvent[];
  active: boolean;
  sessionLive: boolean;
  density: ToolActivityDensity;
  onOpenReviewFile?: OpenReviewFileHandler;
}) {
  const project = useContext(ProjectTranscript);
  const visible = project?.visibleEvents(events, sessionLive) ?? events;
  if (project?.isStepRun(visible))
    return <project.AgentSteps events={visible} live={sessionLive} />;
  const { proposals, remaining: unproposed } = splitAutomationProposals(visible);
  const { spawns, remaining: unspawned } = splitSpawns(unproposed);
  const Update = project?.Update;
  const { pairs: updates, remaining } = Update
    ? splitCalls(unspawned, isProjectUpdateCall)
    : { pairs: [], remaining: unspawned };
  const group = (groupEvents: TranscriptEvent[]) => (
    <ToolGroupItem
      events={groupEvents}
      active={active}
      sessionLive={sessionLive}
      density={density}
      onOpenReviewFile={onOpenReviewFile}
    />
  );
  if (proposals.length === 0 && spawns.length === 0 && updates.length === 0)
    return visible.length ? group(visible) : null;
  return (
    <div className="space-y-2.5">
      {spawns.length > 0 && <SpawnCard spawns={spawns} sessionLive={sessionLive} />}
      {proposals.map(({ call, result }) => (
        <Suspense
          key={call.id}
          fallback={
            <div
              className="rounded-xl bg-surface/35 px-4 py-3 text-caption text-muted"
              aria-busy="true"
            >
              Loading automation proposal…
            </div>
          }
        >
          <AutomationProposalCard call={call} result={result} running={active && !result} />
        </Suspense>
      ))}
      {remaining.length > 0 ? group(remaining) : null}
      {/* A lead acts, then tells the user what came of it. */}
      {Update &&
        updates.map(({ call, result }) => <Update key={call.id} call={call} result={result} />)}
    </div>
  );
}

export interface FeedItemViewProps {
  item: FeedItem;
  live: boolean;
  // The message body is still receiving streamed text, even when tool rows
  // after it mean this is not the feed's live tail and must not draw a caret.
  textStreaming?: boolean;
  // True while the item's owning turn is still streaming, regardless of where
  // it sits. Subagent waves need this rather than `live`: work continues after
  // the wave stops being the last item (a plan update or assistant text follows it),
  // and treating that as settled froze the card on "Never started".
  sessionLive?: boolean;
  compacting?: boolean;
  cwd?: string;
  onOpenDiff?: (c: FileChange) => void;
  onOpenReviewFile?: OpenReviewFileHandler;
  onOpenChildSession?: (target: ChildSessionTarget) => void;
  childSessionActivity?: (target: ChildSessionTarget) => ChildSessionActivity | undefined;
  liveTiming?: boolean;
  specContent?: string;
  isFinalResponse?: boolean;
  // The chat's last row while it is idle: its reply says what the chat still has
  // going: processes left running.
  isLatestReply?: boolean;
  // Set only on a settled final response an idle chat can fork from; the
  // latest response carries no point because it forks the whole chat.
  onFork?: (forkPointId?: string) => void;
  forkPointId?: string;
  forking?: boolean;
  // Render-only detail level for tool runs (aggregate line / per-tool lines /
  // inline bodies). Never a feed input: changing it re-renders rows in place.
  density?: ToolActivityDensity;
  // Whether folded diff runs render expanded by default.
  inlineDiffs?: boolean;
  // A Project's lead or worker chat, where the lead's words to a worker read as notices.
  inProject?: boolean;
}

function densityOf(props: FeedItemViewProps): ToolActivityDensity {
  return props.density ?? DEFAULT_TOOL_ACTIVITY.density;
}

function openCapturedChange(
  change: FileChange,
  onOpenReviewFile?: OpenReviewFileHandler,
  onOpenDiff?: (c: FileChange) => void,
): (() => void) | undefined {
  if (onOpenReviewFile)
    return () => {
      onOpenReviewFile(change.path, change);
    };
  if (onOpenDiff)
    return () => {
      onOpenDiff(change);
    };
  return undefined;
}

// The spec is rendered in the pinned card. Suppress an assistant message only
// when it is exactly that spec text (avoid double-rendering the same plan);
// never hide other prose just because spec mode is active (#14).
export function isSpecEcho(text: string, specContent: string | undefined): boolean {
  return Boolean(specContent && text.trim() && text.trim() === specContent.trim());
}

// The assistant's streaming text row. The caret means "text is flowing": it is
// drawn by CSS at the end of the last line while `md-typing` is set, stops
// after a short idle gap (and never appears for app blocks, which render their
// own building status) so a wedged pending flag cannot leave it blinking.
// The action row belongs to the turn's settled final response only.
const AssistantMessage = memo(function AssistantMessage({
  text,
  ts,
  streamId,
  live,
  textStreaming = live,
  isFinalResponse,
  onFork,
  forkPointId,
  forking,
  specContent,
  spoken,
  isLatestReply,
  projectReplyId,
  reportId,
}: {
  text: string;
  ts: number;
  // The session this text streams in, so the caret's shared idle record is
  // never shared with another session whose tail happens to read the same.
  streamId: string;
  live: boolean;
  textStreaming?: boolean;
  isFinalResponse?: boolean;
  onFork?: (forkPointId?: string) => void;
  forkPointId?: string;
  forking?: boolean;
  specContent?: string;
  /** The reply was said out loud in a voice conversation. */
  spoken?: boolean;
  /** The chat's latest settled reply: it says what the chat still has going. */
  isLatestReply?: boolean;
  /** In a Project chat, the event this reply shows on, under which its Library outputs sit. */
  projectReplyId?: string;
  /** Set on a report kept out of its turn's fold, which shows as a short preview that opens in place. */
  reportId?: string;
}) {
  const ReplyOutputs = useContext(ProjectTranscript)?.ReplyOutputs;
  const appOwnsLiveStatus = live && hasAppBlock(text);
  // A live echo of the pinned spec shows no caret of its own: the feed's
  // Working cue speaks for it, so there is never more than one live cue.
  const echo = isSpecEcho(text, specContent);
  const typing = useStreamingActivity(streamId, text, live && !appOwnsLiveStatus && !echo);
  // Only a settled echo yields to the pinned spec card; collapsing a row
  // mid-stream would jolt the virtualized feed.
  if (!live && echo) return null;
  const chatStatus = isLatestReply ? (
    <Suspense fallback={null}>
      <BackgroundLine appSessionId={streamId} />
    </Suspense>
  ) : null;
  const hasActions = !live && isFinalResponse && text.trim() !== '';
  const body = <MessageBody text={text} live={textStreaming} />;
  return (
    // min-w-0 so a wide table or a long unbroken URL scrolls inside the message
    // rather than widening the row past the transcript.
    <div className={`group/msg relative min-w-0${typing ? ' md-typing' : ''}`}>
      {spoken && (
        <div className="mb-1.5">
          <SpokenMark />
        </div>
      )}
      {reportId !== undefined && !live ? <ReportClamp id={reportId}>{body}</ReportClamp> : body}
      {ReplyOutputs && projectReplyId !== undefined && <ReplyOutputs id={projectReplyId} />}
      {hasActions ? (
        <ResponseActions
          text={copyTextForMessage(text)}
          ts={ts}
          {...(onFork !== undefined
            ? {
                onFork: () => {
                  onFork(forkPointId);
                },
              }
            : {})}
          {...(forking !== undefined ? { forking } : {})}
        >
          {chatStatus}
        </ResponseActions>
      ) : null}
      {/* A reply with no actions of its own still says what the chat has going. */}
      {!hasActions && !live && chatStatus ? (
        <div className="-ml-1.5 mt-1.5 flex h-control-sm items-center">{chatStatus}</div>
      ) : null}
    </div>
  );
});

function inlineDiffsOf(props: FeedItemViewProps): boolean {
  return props.inlineDiffs ?? DEFAULT_TOOL_ACTIVITY.inlineDiffs;
}

function itemUsesChildSessions(item: FeedItem): boolean {
  if (item.type === 'child_session' || item.type === 'child_sessions') return true;
  if (item.type === 'worked') return item.items.some(itemUsesChildSessions);
  return false;
}

function childSessionTargetsIn(item: FeedItem): ChildSessionTarget[] {
  if (item.type === 'child_session') return [childSessionTargetFromEvent(item.event)];
  if (item.type === 'child_sessions') return item.events.map(childSessionTargetFromEvent);
  if (item.type === 'worked') return item.items.flatMap(childSessionTargetsIn);
  return [];
}

// Activity values are memoized on the child entry and its latest transcript
// event, so the same reference from both callbacks means nothing about this
// target changed — even though the two closures scan different transcript
// versions. The callback identity itself says nothing and is never compared.
function sameChildActivity(prev: FeedItemViewProps, next: FeedItemViewProps): boolean {
  if (!itemUsesChildSessions(next.item)) return true;
  for (const target of childSessionTargetsIn(next.item)) {
    if (prev.childSessionActivity?.(target) !== next.childSessionActivity?.(target)) return false;
  }
  return true;
}

function sameChildSessionInputs(prev: FeedItemViewProps, next: FeedItemViewProps): boolean {
  return (
    !itemUsesChildSessions(next.item) ||
    (prev.onOpenChildSession === next.onOpenChildSession && sameChildActivity(prev, next))
  );
}

// Lets memo skip the many static items while a response streams, re-rendering
// only the growing tail.
export function feedItemPropsEqual(prev: FeedItemViewProps, next: FeedItemViewProps): boolean {
  // Live-updating spawn lines re-render when their child's activity value
  // changes — a quiet child's is reference-stable, so its line skips every
  // commit carried by other streams. A child_sessions wave skips unless this
  // card's events, dock (including throttled snapshots), or liveness changed.
  // Settled worked groups compare nested items so a later streaming turn does
  // not rebuild every historical fold. Only folds that actually nest a wave
  // watch dock identity; messages and tool rows stay out.
  if (next.item.type === 'turn_skeleton') {
    return prev.item.type === 'turn_skeleton' && prev.item.outline === next.item.outline;
  }
  if (next.item.type === 'child_sessions') {
    return (
      prev.live === next.live &&
      prev.textStreaming === next.textStreaming &&
      prev.sessionLive === next.sessionLive &&
      prev.onOpenChildSession === next.onOpenChildSession &&
      sameChildActivity(prev, next) &&
      sameFeedEvents(prev.item, next.item)
    );
  }
  return (
    prev.live === next.live &&
    prev.textStreaming === next.textStreaming &&
    prev.sessionLive === next.sessionLive &&
    prev.compacting === next.compacting &&
    prev.liveTiming === next.liveTiming &&
    prev.specContent === next.specContent &&
    prev.cwd === next.cwd &&
    prev.isFinalResponse === next.isFinalResponse &&
    prev.isLatestReply === next.isLatestReply &&
    prev.onFork === next.onFork &&
    prev.forkPointId === next.forkPointId &&
    prev.forking === next.forking &&
    densityOf(prev) === densityOf(next) &&
    inlineDiffsOf(prev) === inlineDiffsOf(next) &&
    prev.inProject === next.inProject &&
    prev.onOpenDiff === next.onOpenDiff &&
    prev.onOpenReviewFile === next.onOpenReviewFile &&
    prev.onOpenChildSession === next.onOpenChildSession &&
    sameChildSessionInputs(prev, next) &&
    sameFeedEvents(prev.item, next.item)
  );
}

export const FeedItemView = memo(function FeedItemView({
  item,
  live,
  textStreaming,
  sessionLive,
  compacting,
  cwd,
  onOpenDiff,
  onOpenReviewFile,
  onOpenChildSession,
  childSessionActivity,
  liveTiming,
  specContent,
  isFinalResponse,
  isLatestReply,
  onFork,
  forkPointId,
  forking,
  density = DEFAULT_TOOL_ACTIVITY.density,
  inlineDiffs = DEFAULT_TOOL_ACTIVITY.inlineDiffs,
  inProject,
}: FeedItemViewProps) {
  const project = useContext(ProjectTranscript);
  switch (item.type) {
    case 'message': {
      if (item.event.author === 'user') {
        // A started chat's brief and a message from another chat are DROIDEX
        // speaking, not the user.
        const notices = chatNotices(item.event.text, inProject ? project?.notices : undefined);
        if (notices) return <ChatNotices notices={notices} />;
        return <UserBubble event={item.event} />;
      }
      return (
        <AssistantMessage
          text={item.event.text ?? ''}
          ts={item.event.endTs ?? item.event.ts}
          streamId={item.event.appSessionId}
          live={live}
          textStreaming={textStreaming}
          isFinalResponse={isFinalResponse}
          isLatestReply={isLatestReply}
          {...(onFork !== undefined ? { onFork } : {})}
          {...(forkPointId !== undefined ? { forkPointId } : {})}
          {...(forking !== undefined ? { forking } : {})}
          specContent={specContent}
          spoken={item.event.spoken}
          {...(item.clamped ? { reportId: item.event.id } : {})}
          {...(inProject ? { projectReplyId: item.event.id } : {})}
        />
      );
    }
    case 'thinking':
      return (
        <ThinkingItem
          text={item.event.text ?? ''}
          durationMs={item.durationMs}
          active={live}
          startTs={liveTiming ? item.event.ts : undefined}
        />
      );
    case 'child_session':
      return (
        <ChildSessionLine
          event={item.event}
          onOpen={onOpenChildSession}
          activity={childSessionActivity?.(childSessionTargetFromEvent(item.event))}
        />
      );
    case 'child_sessions': {
      // The record of a wave the turn spawned, one line an agent. The live
      // view of running agents is the line docked above the composer.
      return (
        <>
          {item.events.map((event) => (
            <ChildSessionLine
              key={event.id}
              event={event}
              onOpen={onOpenChildSession}
              activity={childSessionActivity?.(childSessionTargetFromEvent(event))}
            />
          ))}
        </>
      );
    }
    case 'status': {
      if (isSettingsStatus(item.event)) return <TranscriptNotice event={item.event} />;
      const text = item.event.text ?? '';
      if (item.event.kind === 'compaction') return <CompactionDivider compactType="auto" />;
      if (compacting) return <CompactingIndicator />;
      if (isCompactionCompleteStatus(text))
        return <CompactionDivider compactType={item.event.compactType} />;
      if (live) return <span className="shimmer-text text-body-strong">{text}</span>;
      const notice = statusNotice(text);
      return notice ? (
        <ChatNotices notices={[notice]} />
      ) : (
        <span className="block text-body text-muted break-words">{text}</span>
      );
    }
    case 'error':
      return item.event.errorKind === 'usage_limit' ? (
        <TranscriptNotice event={item.event} />
      ) : (
        <ErrorLine text={item.event.text ?? ''} attempts={item.attempts} />
      );
    case 'diff':
      return (
        <DiffCard
          change={item.change}
          running={(sessionLive ?? live) && item.pending === true}
          cwd={cwd}
          onOpen={openCapturedChange(item.change, onOpenReviewFile, onOpenDiff)}
        />
      );
    case 'diffs':
      return (
        <DiffGroup
          changes={item.changes}
          cwd={cwd}
          onOpenDiff={onOpenDiff}
          onOpenReviewFile={onOpenReviewFile}
          inlineDiffs={inlineDiffs}
          live={sessionLive ?? live}
        />
      );
    case 'generated_images':
      return (
        <LazyBoundary
          loading={
            item.images.length > 1 ? (
              <div className="my-1.5 size-40 rounded-xl bg-elevated" />
            ) : (
              <div className="my-1.5 aspect-square w-chat-card max-w-full rounded-xl bg-elevated" />
            )
          }
        >
          <GeneratedImages images={item.images} live={sessionLive ?? live} />
        </LazyBoundary>
      );
    case 'canvas_artifact':
      return (
        <Suspense fallback={null}>
          {item.activity.action === 'theme' ? (
            <KitChip appSessionId={item.event.appSessionId} activity={item.activity} />
          ) : (
            <CanvasArtifactCard appSessionId={item.event.appSessionId} activity={item.activity} />
          )}
        </Suspense>
      );
    case 'screen': {
      const ScreenKind = item.screen === 'browser' ? BrowserCard : ComputerCard;
      return (
        <LazyBoundary loading={<div className="my-1.5 h-14" />}>
          <ScreenKind
            events={item.events}
            working={!item.ended && (sessionLive ?? live)}
            ended={item.ended}
          />
        </LazyBoundary>
      );
    }
    case 'tools':
      return (
        <ToolGroupWithCards
          events={item.events}
          active={live}
          sessionLive={sessionLive ?? live}
          density={density}
          // A tool row names a path and carries no captured change, so without a
          // workspace there is nothing for Review to open: it stays plain text.
          onOpenReviewFile={cwd ? onOpenReviewFile : undefined}
        />
      );
    case 'turnChanges':
      return <TurnChangesRow item={item} cwd={cwd} onOpenFile={onOpenReviewFile} />;
    case 'pullRequest':
      return (
        <ChatPullRequestCard appSessionId={item.appSessionId} url={item.url} action={item.action} />
      );
    case 'turn_skeleton':
      return <TurnSkeleton outline={item.outline} />;
    case 'worked':
      // Completed turns fold identically at every density; the density reaches
      // the folded children so a compact feed keeps aggregate lines inside an
      // expanded Worked group (two-level disclosure). Nested rows stay
      // `live={false}` so their own streaming chrome stops; MessageFeed scopes
      // sessionLive to the owning turn, so settled folds stay still.
      return (
        <WorkedGroup item={item}>
          {item.items.map((child) => (
            <FeedItemView
              key={child.key}
              item={child}
              live={false}
              sessionLive={sessionLive}
              cwd={cwd}
              onOpenDiff={onOpenDiff}
              onOpenReviewFile={onOpenReviewFile}
              onOpenChildSession={onOpenChildSession}
              childSessionActivity={childSessionActivity}
              specContent={specContent}
              density={density}
              inlineDiffs={inlineDiffs}
            />
          ))}
        </WorkedGroup>
      );
  }
}, feedItemPropsEqual);
