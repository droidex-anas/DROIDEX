import { useRef, useLayoutEffect, useMemo, useState, useCallback, type ReactNode } from 'react';
import { shallowEqual, useStoreDispatch, useStoreSelector } from '../hooks/useStore';
import type { ChildAccess, ChildRuntimeState } from '../hooks/storeChildSession';
import { useFollowLatest } from '../hooks/useFollowLatest';
import { interruptVisibleSession } from '../lib/commands';
import { utilityPanelForSession } from '../lib/utilityPanel';
import { motion, AnimatePresence } from 'framer-motion';
import { PanelLeft, Maximize, X, Check, ChevronLeft } from '@droidex/icons';

import type {
  TranscriptEvent,
  BridgeFeature,
  ChildSessionSummary,
  ProgressEntry,
} from '@droidex/protocol';
import type { FileChange } from '../lib/diff';
import { displayPath } from '../lib/pathDisplay';
import { DiffFull } from './DiffView';
import {
  childSessionActivityForTarget,
  childSessionIdForFeature,
  childSessionLabel,
  childSelectionForFeature,
  findChildSessionForTarget,
  orderedChildSessions,
  visibleSessionIsPending,
  visibleSessionTarget,
  type ChildSessionActivity,
} from '../lib/childSessions';
import { sessionIsLive } from '../lib/sessions';
import { MessageFeed } from './MessageFeed';
import ContextColumn from './MissionControlContextPanel';
import FeatureFocus from './MissionControlFeatureDetail';
import PromptInput from './PromptInput';
import { createIncrementalTranscriptFilter } from '../lib/incrementalTranscriptFilter';
import { primaryStreamingTextEvent } from '../lib/transcriptMutation';
import { createChatFeedProjector } from './chatFeedProjector';
import type { FeedItem } from './chatFeed';
import { Dialog, DialogTitle } from './ui/Dialog';
import { Button } from './ui/Button';
import { Tabs, type Segment } from './ui/SegmentedControl';
import { useViewportLayout } from '../hooks/useViewportLayout';

const ACCENT = 'var(--accent)';
const accentMix = (pct: number) => `color-mix(in srgb, var(--accent) ${String(pct)}%, transparent)`;
const EMPTY_TRANSCRIPT: TranscriptEvent[] = [];
const EMPTY_PROGRESS: ProgressEntry[] = [];
const EMPTY_CHILD_SESSIONS: Record<string, ChildSessionSummary> = {};
const EMPTY_CHILD_ACCESS: Record<string, ChildAccess> = {};
const EMPTY_CHILD_RUNTIME: Record<string, ChildRuntimeState> = {};

// A phone shows one of the three panes at a time.
type PhonePane = 'chat' | 'features' | 'context';
const PHONE_PANEL_ID = 'mission-control-phone-pane';
const phoneTabId = (pane: PhonePane) => `mission-control-phone-tab-${pane}`;

/* ════════════════════════ chat ════════════════════════ */

function ChatArea({
  events,
  items,
  live,
  pending,
  cwd,
  onOpenDiff,
  onOpenChildSession,
  childSessionActivity,
  streamingTextEvent,
  big,
}: {
  events: TranscriptEvent[];
  // The transcript's projected rows; used only while the display cap is off,
  // since sliced events no longer correspond to them.
  items: FeedItem[];
  live: boolean;
  pending: boolean;
  cwd?: string;
  onOpenDiff?: (c: FileChange) => void;
  onOpenChildSession?: (target: { toolUseId?: string; label?: string }) => void;
  childSessionActivity?: (target: {
    toolUseId?: string;
    label?: string;
  }) => ChildSessionActivity | undefined;
  streamingTextEvent?: TranscriptEvent;
  big?: boolean;
}) {
  const toolActivity = useStoreSelector((state) => state.toolActivity);
  const { scrollRef, followLatest } = useFollowLatest();
  const capped = events.length > 900;
  const renderEvents = capped ? events.slice(-900) : events;
  const hidden = events.length - renderEvents.length;
  useLayoutEffect(followLatest, [events.length, pending, followLatest]);

  return (
    <div
      ref={scrollRef}
      className="flex-1 min-h-0 min-w-0 overflow-y-auto overflow-x-hidden px-8 py-7 phone:px-4 phone:py-4"
    >
      <div className={`mx-auto min-w-0 ${big ? 'max-w-3xl' : 'max-w-2xl'}`}>
        {hidden > 0 && (
          <div className="mb-4 text-center text-caption text-pretty tabular-nums text-muted">
            Showing latest {renderEvents.length.toLocaleString()} of{' '}
            {events.length.toLocaleString()} events.
          </div>
        )}

        <MessageFeed
          events={renderEvents}
          {...(!capped ? { items } : {})}
          pending={pending}
          streamingTextEvent={streamingTextEvent}
          cwd={cwd}
          onOpenDiff={onOpenDiff}
          onOpenChildSession={onOpenChildSession}
          density={toolActivity.density}
          inlineDiffs={toolActivity.inlineDiffs}
          childSessionActivity={childSessionActivity}
          scrollElementRef={scrollRef}
          onListResize={followLatest}
        />

        {events.length === 0 && !pending && (
          <div className="py-24 text-center text-body text-muted">
            {live ? 'Waiting for the agent…' : 'Direct the orchestrator to begin.'}
          </div>
        )}
      </div>
    </div>
  );
}

/* ════════════════════════ left: features ════════════════════════ */

function FeaturesColumn({
  features,
  selectedId,
  onSelect,
  big,
  paused,
}: {
  features: BridgeFeature[];
  selectedId: string | null;
  onSelect: (f: BridgeFeature) => void;
  big?: boolean;
  paused?: boolean;
}) {
  const milestones = useMemo(() => {
    const map = new Map<string, BridgeFeature[]>();
    features.forEach((f) => {
      const m = f.milestone ?? 'Tasks';
      const milestoneFeatures = map.get(m);
      if (milestoneFeatures) milestoneFeatures.push(f);
      else map.set(m, [f]);
    });
    return Array.from(map.entries());
  }, [features]);

  const numberOf = useMemo(() => {
    const map = new Map<string, number>();
    features.forEach((f, i) => map.set(f.id, i + 1));
    return map;
  }, [features]);

  return (
    <div
      className={`flex-1 min-h-0 overflow-y-auto pb-4 space-y-4 ${big ? '-mx-6 -mb-6 px-4' : 'px-2.5 pt-2 phone:px-2'}`}
    >
      {milestones.map(([milestone, feats]) => (
        <div key={milestone}>
          <span className="block px-2 mb-1 text-mission-meta font-medium text-muted/70 uppercase tracking-wider">
            {milestone}
          </span>
          <div className="space-y-px">
            {feats.map((f) => {
              const active = selectedId === f.id;
              const completed = f.status === 'completed';
              const running = f.status === 'in_progress';
              return (
                <button
                  key={f.id}
                  onClick={() => {
                    onSelect(f);
                  }}
                  className="group relative w-full flex items-center gap-2 text-left pl-3 pr-2 py-1.5 rounded-sm transition-colors phone:pl-2"
                  style={active ? { background: accentMix(7) } : undefined}
                >
                  <span
                    className="absolute left-0 top-1.5 bottom-1.5 w-0.5 rounded-full transition-opacity"
                    style={{ background: ACCENT, opacity: active ? 1 : running ? 0.45 : 0 }}
                  />
                  <span className="tabular-nums text-mission-meta text-muted/70 w-4 shrink-0 text-right">
                    {numberOf.get(f.id)}
                  </span>
                  <span
                    className={`min-w-0 flex-1 truncate ${big ? 'text-mission-body' : 'text-mission-label'} ${
                      completed
                        ? 'text-muted'
                        : active
                          ? 'text-primary'
                          : 'text-secondary group-hover:text-primary'
                    }`}
                  >
                    {f.skillName || f.description}
                  </span>
                  {running && !paused ? (
                    <span className="shimmer-text text-mission-meta font-medium uppercase tracking-wide shrink-0">
                      working
                    </span>
                  ) : completed ? (
                    <Check className="w-3 h-3 shrink-0 text-muted/60" strokeWidth={2.5} />
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ))}
      {features.length === 0 && (
        <div className="px-3 py-8 text-mission-label text-pretty text-muted">
          Planning features…
        </div>
      )}
    </div>
  );
}

/* ════════════════════════ panel header ════════════════════════ */

function ExpansionHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="mb-3 flex shrink-0 items-center justify-between gap-3">
      <DialogTitle className="min-w-0">
        <span className="block truncate">{title}</span>
      </DialogTitle>
      <Button variant="ghost" size="sm" icon={X} aria-label={`Close ${title}`} onClick={onClose} />
    </div>
  );
}

function PanelHeader({
  title,
  count,
  onExpand,
  onCollapse,
}: {
  title: string;
  count?: string;
  onExpand: () => void;
  onCollapse?: () => void;
}) {
  return (
    <div
      data-electron-drag-region
      className="flex items-center justify-between px-4 h-11 shrink-0 border-b border-divider"
    >
      <span className="flex items-center gap-2">
        <span className="text-mission-meta font-medium tracking-panel text-secondary uppercase">
          {title}
        </span>
        {count && <span className="tabular-nums text-mission-meta text-muted">{count}</span>}
      </span>
      <div className="flex items-center gap-0.5">
        <button
          onClick={onExpand}
          title="Expand"
          className="p-1 rounded-sm text-muted/60 hover:text-primary hover:bg-elevated transition-colors"
        >
          <Maximize className="size-icon-sm" />
        </button>
        {onCollapse && (
          <button
            onClick={onCollapse}
            title="Collapse"
            className="p-1 rounded-sm text-muted/60 hover:text-primary hover:bg-elevated transition-colors"
          >
            <PanelLeft className="size-icon-sm" />
          </button>
        )}
      </div>
    </div>
  );
}

/* ════════════════════════ main ════════════════════════ */

export default function MissionControl() {
  const dispatch = useStoreDispatch();
  const missionState = useStoreSelector((state) => {
    const appSessionId = state.activeAppSessionId;
    return {
      mission: appSessionId ? (state.sessions[appSessionId] ?? null) : null,
      utilityOpen: utilityPanelForSession(state.utilityPanels, appSessionId).open,
      transcript: appSessionId
        ? (state.transcripts[appSessionId] ?? EMPTY_TRANSCRIPT)
        : EMPTY_TRANSCRIPT,
      transcriptMutation: appSessionId ? state.transcriptMutations[appSessionId] : undefined,
      transcriptRetainedCost: appSessionId ? (state.transcriptRetainedCost[appSessionId] ?? 0) : 0,
      progress: appSessionId ? (state.progress[appSessionId] ?? EMPTY_PROGRESS) : EMPTY_PROGRESS,
      childSessions: appSessionId
        ? (state.childSessions[appSessionId] ?? EMPTY_CHILD_SESSIONS)
        : EMPTY_CHILD_SESSIONS,
      childAccess: appSessionId
        ? (state.childAccess[appSessionId] ?? EMPTY_CHILD_ACCESS)
        : EMPTY_CHILD_ACCESS,
      childRuntime: appSessionId
        ? (state.childRuntime[appSessionId] ?? EMPTY_CHILD_RUNTIME)
        : EMPTY_CHILD_RUNTIME,
      selectedChild:
        appSessionId && state.selectedChild?.parentAppSessionId === appSessionId
          ? state.selectedChild
          : null,
      rightPanelOpen: state.rightPanelOpen,
      models: state.models,
      pendingAutonomy: appSessionId ? appSessionId in state.pendingAutonomy : false,
    };
  }, shallowEqual);
  const {
    mission,
    utilityOpen,
    transcript: allTx,
    transcriptMutation,
    transcriptRetainedCost,
    progress,
    childSessions: childSessionsById,
    childAccess,
    childRuntime,
    selectedChild,
    rightPanelOpen,
    models,
    pendingAutonomy,
  } = missionState;
  const toolActivity = useStoreSelector((state) => state.toolActivity);
  const [selectedFeatureId, setSelectedFeatureId] = useState<string | null>(null);
  const [focusOpen, setFocusOpen] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [expanded, setExpanded] = useState<'features' | 'context' | null>(null);
  const [openDiff, setOpenDiff] = useState<FileChange | null>(null);
  const { phone } = useViewportLayout();
  const [phonePane, setPhonePane] = useState<PhonePane>('chat');
  const closeExpanded = () => {
    setExpanded(null);
  };
  const closeDiff = () => {
    setOpenDiff(null);
  };
  const feedProjectorRef = useRef<ReturnType<typeof createChatFeedProjector> | null>(null);
  feedProjectorRef.current ??= createChatFeedProjector();
  const featureEventsProjectorRef = useRef<ReturnType<
    typeof createIncrementalTranscriptFilter
  > | null>(null);
  featureEventsProjectorRef.current ??= createIncrementalTranscriptFilter();

  const features = mission?.features ?? [];
  const childSessions = useMemo(
    () => (mission ? orderedChildSessions(Object.values(childSessionsById)) : []),
    [mission, childSessionsById],
  );
  const visibleTarget = visibleSessionTarget(
    mission?.appSessionId,
    selectedChild,
    mission ? { [mission.appSessionId]: childSessionsById } : {},
    mission ? { [mission.appSessionId]: childAccess } : {},
  );

  const selectChild = useCallback(
    (childSessionId: string | null) => {
      if (!mission) return;
      setFocusOpen(false);
      dispatch({
        type: 'SELECT_CHILD',
        selection: childSessionId
          ? { parentAppSessionId: mission.appSessionId, childSessionId }
          : null,
      });
    },
    [dispatch, mission],
  );

  // Click a spawn name in the orchestrator transcript to select that exact child.
  const openChildSession = useCallback(
    (target: { toolUseId?: string; label?: string }) => {
      const childSession = findChildSessionForTarget(childSessions, target);
      if (!childSession) return;
      selectChild(childSession.childSessionId);
    },
    [childSessions, selectChild],
  );

  const childSessionActivity = useCallback(
    (target: { toolUseId?: string; label?: string }) => {
      return childSessionActivityForTarget(childSessions, allTx, target);
    },
    [childSessions, allTx],
  );
  const isLive = mission ? sessionIsLive(mission) : false;
  const visibleChildSessionId =
    visibleTarget.kind === 'child' ? visibleTarget.child.childSessionId : null;
  const selectedFeature = features.find((f) => f.id === selectedFeatureId) ?? null;
  const selectedFeatureChildSessionId = selectedFeature
    ? childSessionIdForFeature(progress, selectedFeature.id)
    : undefined;
  // The incremental transcript filter compares predicate identity, so the
  // includes closure must stay referentially stable across renders.
  const featureEventsIncludes = useCallback(
    (event: TranscriptEvent) => event.sourceSessionId === selectedFeatureChildSessionId,
    [selectedFeatureChildSessionId],
  );
  const phaseLabel = mission
    ? mission.phase === 'completed'
      ? 'Completed'
      : mission.phase === 'failed'
        ? 'Failed'
        : mission.phase === 'paused'
          ? 'Paused'
          : mission.phase === 'awaiting_plan_approval'
            ? 'Awaiting approval'
            : mission.phase === 'awaiting_run_start'
              ? 'Awaiting start'
              : 'Idle'
    : 'Idle';

  if (!mission) return null;

  const selectedChildSession = visibleTarget.kind === 'child' ? visibleTarget.child : undefined;
  const onOrchestrator = visibleChildSessionId === null;
  const visibleIsLive = visibleTarget.kind === 'child' ? visibleTarget.canInterrupt : isLive;
  const selectedChildIndex = selectedChildSession
    ? childSessions.findIndex(
        (child) => child.childSessionId === selectedChildSession.childSessionId,
      )
    : -1;
  const visibleAgentLabel = selectedChildSession
    ? childSessionLabel(selectedChildSession, Math.max(0, selectedChildIndex))
    : 'Orchestrator';
  const visiblePending = visibleSessionIsPending(visibleTarget, isLive, isLive ? 'primary' : null);
  // The chat's own projector scopes the interleaved transcript to the visible
  // session and reuses completed feed rows for a proven append, so a streaming
  // token no longer rebuilds every row the mission already had.
  const projection = feedProjectorRef.current({
    conversationKey: `${mission.appSessionId}:${visibleChildSessionId ?? 'primary'}:mission`,
    allTranscript: allTx,
    transcriptMutation,
    childSessionId: visibleChildSessionId,
    pending: visiblePending,
    retainedCost: transcriptRetainedCost,
    options: {
      childSessionCards: onOrchestrator,
      foldLiveTurn: toolActivity.density === 'compact',
    },
  });
  const events = projection.visibleTranscript;
  const streamingTextEvent = onOrchestrator
    ? primaryStreamingTextEvent(allTx, transcriptMutation, visiblePending)
    : undefined;

  const selectFeature = (f: BridgeFeature) => {
    setSelectedFeatureId(f.id);
    selectChild(childSelectionForFeature(progress, childSessions, f.id));
    setFocusOpen(true);
  };

  const selectedFeatureEvents = selectedFeatureChildSessionId
    ? featureEventsProjectorRef.current({
        conversationKey: `${mission.appSessionId}:${selectedFeatureChildSessionId}:feature`,
        source: allTx,
        mutation: transcriptMutation,
        includes: featureEventsIncludes,
      })
    : [];
  const done = features.filter((f) => f.status === 'completed').length;

  const status = (
    <div className="flex items-center gap-2 shrink-0">
      {visibleIsLive ? (
        <>
          <span className="shimmer-text text-label leading-none">{visibleAgentLabel} working</span>
          <button
            onClick={() => {
              interruptVisibleSession(mission.appSessionId, visibleChildSessionId);
            }}
            className="px-2 py-1 rounded-sm text-mission-meta text-muted hover:text-primary border border-divider hover:border-divider-strong transition-colors"
          >
            Stop
          </button>
        </>
      ) : (
        <span className="text-caption text-muted capitalize">{phaseLabel}</span>
      )}
    </div>
  );
  // The orchestrator's chat, or one worker's or validator's in its place.
  const chatContent = (
    <>
      {focusOpen && selectedFeature ? (
        <FeatureFocus
          feature={selectedFeature}
          events={selectedFeatureEvents}
          cwd={mission.cwd}
          onBack={() => {
            setFocusOpen(false);
          }}
          onOpenDiff={setOpenDiff}
        />
      ) : (
        <ChatArea
          key={`${mission.appSessionId}:${visibleChildSessionId ?? 'primary'}`}
          events={events}
          items={projection.feedItems}
          live={visibleIsLive}
          pending={visiblePending}
          cwd={mission.cwd}
          onOpenDiff={setOpenDiff}
          onOpenChildSession={onOrchestrator ? openChildSession : undefined}
          childSessionActivity={onOrchestrator ? childSessionActivity : undefined}
          streamingTextEvent={streamingTextEvent}
        />
      )}
      <PromptInput appSessionId={mission.appSessionId} />
    </>
  );
  const overlays = (
    <>
      {/* ─── Expand overlays ─── */}
      <AnimatePresence>
        {expanded === 'features' && (
          <Dialog key="features" size="expanded" onClose={closeExpanded}>
            <ExpansionHeader title="Features" onClose={closeExpanded} />
            <FeaturesColumn
              features={features}
              selectedId={selectedFeatureId}
              onSelect={(f) => {
                selectFeature(f);
                setExpanded(null);
              }}
              big
              paused={mission.phase === 'paused'}
            />
          </Dialog>
        )}
        {expanded === 'context' && (
          <Dialog key="context" size="expanded" onClose={closeExpanded}>
            <ExpansionHeader title="Context" onClose={closeExpanded} />
            <ContextColumn
              mission={mission}
              childSessions={childSessions}
              progress={progress}
              selectedChildSessionId={visibleChildSessionId}
              primaryIsLive={isLive}
              models={models}
              pendingAutonomy={pendingAutonomy}
              childRuntime={childRuntime}
              onSelectChild={(childSessionId) => {
                selectChild(childSessionId);
                setExpanded(null);
              }}
              big
            />
          </Dialog>
        )}
        {openDiff && (
          <Dialog key="diff" size="expanded" onClose={closeDiff}>
            <ExpansionHeader title={displayPath(openDiff.path, mission.cwd)} onClose={closeDiff} />
            <DiffFull change={openDiff} cwd={mission.cwd} />
          </Dialog>
        )}
      </AnimatePresence>
    </>
  );

  if (phone) {
    const panes: Segment<PhonePane>[] = [
      { value: 'chat', label: 'Chat' },
      {
        value: 'features',
        label: 'Features',
        ...(features.length > 0
          ? {
              trailing: (
                <span className="tabular-nums text-muted">
                  {done}/{features.length}
                </span>
              ),
            }
          : {}),
      },
      { value: 'context', label: 'Context' },
    ];
    // Picking a feature or an agent opens its conversation in the chat pane.
    const openInChat = () => {
      setPhonePane('chat');
    };
    let pane: ReactNode;
    if (phonePane === 'features') {
      pane = (
        <FeaturesColumn
          features={features}
          selectedId={selectedFeatureId}
          onSelect={(f) => {
            selectFeature(f);
            openInChat();
          }}
          paused={mission.phase === 'paused'}
        />
      );
    } else if (phonePane === 'context') {
      pane = (
        <ContextColumn
          mission={mission}
          childSessions={childSessions}
          progress={progress}
          selectedChildSessionId={visibleChildSessionId}
          primaryIsLive={isLive}
          models={models}
          pendingAutonomy={pendingAutonomy}
          childRuntime={childRuntime}
          onSelectChild={(childSessionId) => {
            selectChild(childSessionId);
            openInChat();
          }}
        />
      );
    } else {
      pane = (
        <>
          {/* Text sits on the chat's 16px edge; a leading back button sits on the top bar's. */}
          <div
            className={`flex h-11 shrink-0 items-center gap-2 ${selectedChildSession ? 'px-2' : 'px-4'}`}
          >
            {selectedChildSession && (
              <Button
                variant="ghost"
                size="md"
                icon={ChevronLeft}
                aria-label="Back to the orchestrator"
                onClick={() => {
                  selectChild(null);
                }}
                className="relative before:absolute before:-inset-1.5"
              />
            )}
            <span className="min-w-0 flex-1 truncate text-label text-secondary">
              {visibleAgentLabel}
            </span>
            {status}
          </div>
          {chatContent}
        </>
      );
    }
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <div className="shrink-0 px-4 pb-1">
          <Tabs
            label="Mission view"
            options={panes}
            value={phonePane}
            onChange={setPhonePane}
            size="md"
            fill
            tabId={phoneTabId}
            panelId={PHONE_PANEL_ID}
          />
        </div>
        <div
          id={PHONE_PANEL_ID}
          role="tabpanel"
          aria-labelledby={phoneTabId(phonePane)}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        >
          {pane}
        </div>
        {overlays}
      </div>
    );
  }

  return (
    <div className="flex flex-col flex-1 min-h-0 min-w-0 overflow-hidden">
      {/* Mission Control starts with its own drag row instead of leading its
          headers past the window controls: the rail below is a fixed-width
          column, and the collapsed rail is narrower than that lead. */}
      <div data-electron-drag-region className="h-9 shrink-0" />
      <div className="flex-1 flex min-h-0 min-w-0">
        {/* ─── Features rail ─── */}
        {railCollapsed ? (
          <div className="w-11 shrink-0 flex flex-col items-center py-3 border-r border-divider bg-surface/20">
            <button
              onClick={() => {
                setRailCollapsed(false);
              }}
              title="Expand features"
              className="p-1.5 rounded-sm text-muted hover:text-primary hover:bg-elevated transition-colors"
            >
              <PanelLeft className="size-icon-md" />
            </button>
            <span className="mt-3 text-mission-meta font-medium tracking-rail text-muted uppercase vertical-rl">
              Features
            </span>
          </div>
        ) : (
          <aside className="w-mission-rail shrink-0 flex flex-col border-r border-divider bg-surface/20">
            <PanelHeader
              title="Features"
              count={features.length > 0 ? `${String(done)}/${String(features.length)}` : undefined}
              onExpand={() => {
                setExpanded('features');
              }}
              onCollapse={() => {
                setRailCollapsed(true);
              }}
            />
            <FeaturesColumn
              features={features}
              selectedId={selectedFeatureId}
              onSelect={selectFeature}
              paused={mission.phase === 'paused'}
            />
          </aside>
        )}

        {/* ─── Center chat ─── */}
        <section className="flex-1 flex flex-col min-h-0 min-w-0 overflow-hidden">
          <div
            data-electron-drag-region
            className="shrink-0 flex items-center justify-between gap-3 pr-6 pl-6 h-12 border-b border-divider"
          >
            <h1 className="text-mission-title font-medium text-primary truncate">
              {mission.title}
            </h1>
            {status}
          </div>
          {chatContent}
        </section>

        {/* ─── Context panel (collapsible via the top-bar context button) ─── */}
        <AnimatePresence initial={false}>
          {rightPanelOpen && !utilityOpen && (
            <motion.aside
              key="mc-context"
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: 272, opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
              className="shrink-0 overflow-hidden flex flex-col border-l border-divider bg-surface/20"
            >
              <div className="flex h-full w-mission-context flex-col">
                <PanelHeader
                  title="Context"
                  onExpand={() => {
                    setExpanded('context');
                  }}
                />
                <ContextColumn
                  mission={mission}
                  childSessions={childSessions}
                  progress={progress}
                  selectedChildSessionId={visibleChildSessionId}
                  primaryIsLive={isLive}
                  models={models}
                  pendingAutonomy={pendingAutonomy}
                  childRuntime={childRuntime}
                  onSelectChild={selectChild}
                />
              </div>
            </motion.aside>
          )}
        </AnimatePresence>
      </div>

      {overlays}
    </div>
  );
}
